#include "customer_page.hpp"
#include "web_window.hpp"

#include <QApplication>
#include <QCryptographicHash>
#include <QFrame>
#include <QJsonArray>
#include <QJsonDocument>
#include <QLabel>
#include <QLineEdit>
#include <QMessageBox>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QPushButton>
#include <QScrollArea>
#include <QScrollBar>
#include <QSettings>
#include <QTimer>
#include <QUrlQuery>
#include <QUuid>
#include <QVariant>
#include <QVBoxLayout>

#include <utility>

namespace {

constexpr qsizetype max_clarifications = 8;
constexpr qsizetype max_clarification_length = 2000;

QNetworkRequest customer_request(QUrl service, const QString& path, const QByteArray& token,
                                 bool owner, qint64 cursor = 0) {
    service.setPath(path);
    if (cursor > 0) {
        QUrlQuery query;
        query.addQueryItem("cursor", QString::number(cursor));
        service.setQuery(query);
    }
    QNetworkRequest request(service);
    request.setTransferTimeout(10000);
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    request.setRawHeader("Accept", "application/json");
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    request.setRawHeader(owner ? "x-team-token" : "x-team-device-token", token);
    return request;
}

QString reply_error(QNetworkReply& reply, const QJsonObject& object) {
    const auto status = reply.attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    if (reply.error() == QNetworkReply::NoError && status >= 200 && status < 300
        && object.value("ok").toBool()) return {};
    const auto message = object.value("error").toObject().value("message").toString();
    if (!message.isEmpty()) return message;
    if (reply.error() != QNetworkReply::NoError) return reply.errorString();
    return QString("服务返回无效响应（HTTP %1）。").arg(status);
}

QLabel* text_label(const QString& text, QWidget* parent) {
    auto* label = new QLabel(text, parent);
    label->setTextFormat(Qt::PlainText);
    label->setWordWrap(true);
    label->setTextInteractionFlags(Qt::TextSelectableByMouse);
    return label;
}

QString pending_id_key(const QString& group, const QJsonObject& fingerprint) {
    const auto hash = QCryptographicHash::hash(QJsonDocument(fingerprint).toJson(QJsonDocument::Compact),
        QCryptographicHash::Sha256).toHex();
    return "coordination/" + group + '/' + QString::fromLatin1(hash);
}

QString load_or_create_pending_id(const QString& key) {
    QSettings settings;
    const auto existing = settings.value(key).toString();
    if (!existing.isEmpty()) return existing;

    const auto id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    settings.setValue(key, id);
    settings.sync();
    return settings.status() == QSettings::NoError ? id : QString{};
}

}  // namespace

CustomerPage::CustomerPage(QNetworkAccessManager& network, DispatchRequest dispatch, OpenTask open_task,
                           QWidget* parent)
    : QFrame(parent), network_(network), dispatch_(std::move(dispatch)), open_task_(std::move(open_task)) {
    setObjectName("page");
    auto* layout = new QVBoxLayout(this);
    layout->setContentsMargins(28, 28, 28, 28);
    layout->setSpacing(12);
    auto* title = new QLabel("客服", this);
    title->setObjectName("pageTitle");
    layout->addWidget(title);

    actions_ = new QBoxLayout(QBoxLayout::LeftToRight);
    refresh_ = new QPushButton("刷新需求", this);
    mode_ = new QPushButton("处理需求", this);
    actions_->addWidget(refresh_);
    actions_->addWidget(mode_);
    actions_->addStretch();
    layout->addLayout(actions_);

    status_ = text_label({}, this);
    status_->setObjectName("muted");
    layout->addWidget(status_);
    scroll_ = new QScrollArea(this);
    scroll_->setWidgetResizable(true);
    scroll_->setFrameShape(QFrame::NoFrame);
    auto* body = new QWidget(scroll_);
    requests_ = new QVBoxLayout(body);
    requests_->setContentsMargins(0, 0, 0, 0);
    requests_->setAlignment(Qt::AlignTop);
    scroll_->setWidget(body);
    layout->addWidget(scroll_, 1);
    next_ = new QPushButton("加载更早的需求", this);
    layout->addWidget(next_, 0, Qt::AlignLeft);

    connect(refresh_, &QPushButton::clicked, this, [this] { refresh(); });
    connect(next_, &QPushButton::clicked, this, [this] { read_requests(true); });
    connect(mode_, &QPushButton::clicked, this, [this] {
        owner_mode_ = !owner_mode_;
        clear_requests();
        refresh();
    });
    auto* refresh_timer = new QTimer(this);
    refresh_timer->setInterval(15000);
    connect(refresh_timer, &QTimer::timeout, this, [this] { refresh_recent_requests(); });
    refresh_timer->start();
    set_status("在团队页配对此设备后，可以提交需求和查看结果。");
    update_controls();
}

void CustomerPage::set_connection(const QUrl& service, const QString& account,
                                 const QByteArray& device_token, const QByteArray& owner_token) {
    if (service_ == service && account_ == account && device_token_ == device_token && owner_token_ == owner_token) return;
    auto prior_reply = active_reply_;
    active_reply_.clear();
    if (prior_reply) prior_reply->abort();
    service_ = service;
    account_ = account;
    device_token_ = device_token;
    owner_token_ = owner_token;
    if (owner_token_.isEmpty()) owner_mode_ = false;
    if (device_token_.isEmpty() && !owner_token_.isEmpty()) owner_mode_ = true;
    selected_conversation_.clear();
    submission_ = {};
    ++chat_scope_;
    clear_requests();
    if (WebWindow::is_active_page(this)) refresh();
    else update_controls();
}

void CustomerPage::clear_requests() {
    const auto prior_refresh = refresh_reply_;
    refresh_reply_.clear();
    if (prior_refresh) prior_refresh->abort();
    recent_requests_ = {};
    conversation_requests_.clear();
    conversation_ids_.clear();
    conversation_cards_.clear();
    cursor_ = 0;
    has_loaded_history_ = false;
    while (auto* item = requests_->takeAt(0)) {
        if (auto* widget = item->widget()) {
            widget->hide();
            widget->deleteLater();
        }
        delete item;
    }
}

void CustomerPage::update_controls() {
    const bool ready = !service_.isEmpty() && active_reply_.isNull();
    refresh_->setEnabled(ready && !(owner_mode_ ? owner_token_ : device_token_).isEmpty());
    mode_->setText(owner_mode_ ? "查看我的需求" : "处理需求");
    mode_->setVisible(!owner_token_.isEmpty() && !device_token_.isEmpty());
    mode_->setEnabled(ready);
    next_->setVisible(cursor_ > 0);
    next_->setEnabled(ready);
}

void CustomerPage::set_status(const QString& message, bool error) {
    status_error_ = error;
    status_->setText(message);
    status_->setStyleSheet(error ? "color: #a12828;" : QString());
}

void CustomerPage::refresh() {
    read_requests(false);
}

void CustomerPage::set_compact(bool compact) {
    actions_->setDirection(compact ? QBoxLayout::TopToBottom : QBoxLayout::LeftToRight);
    for (auto* button : {refresh_, mode_, next_}) button->setMinimumHeight(compact ? 42 : 0);
}

void CustomerPage::append_requests(const QJsonArray& page) {
    for (const auto& entry : page) {
        const auto request = entry.toObject();
        const auto id = request.value("request_id").toString();
        if (id.isEmpty() || conversation_requests_.contains(id)) continue;
        auto* card = request_card(request);
        requests_->addWidget(card);
        conversation_requests_.insert(id, request);
        conversation_ids_.append(id);
        conversation_cards_.insert(id, card);
    }
}

void CustomerPage::read_requests(bool append, const QString& success_message) {
    if (active_reply_ || (append && cursor_ <= 0)) return;
    const auto token = owner_mode_ ? owner_token_ : device_token_;
    if (service_.isEmpty() || token.isEmpty()) {
        set_status("在团队页配对此设备后，可以提交需求和查看结果。");
        update_controls();
        return;
    }
    const auto path = owner_mode_ ? QString("/team/requests") : QString("/customer/requests");
    auto* reply = network_.get(customer_request(service_, path, token, owner_mode_, append ? cursor_ : 0));
    active_reply_ = reply;
    set_status("正在读取需求…");
    update_controls();
    connect(reply, &QNetworkReply::finished, this, [this, reply, append, success_message] {
        const auto object = QJsonDocument::fromJson(reply->readAll()).object();
        const auto error = reply_error(*reply, object);
        reply->deleteLater();
        if (active_reply_ != reply) return;
        active_reply_.clear();
        const auto requests = object.value("requests");
        if (!error.isEmpty() || !requests.isArray()) {
            set_status("读取需求失败。" + error, true);
            update_controls();
            return;
        }
        const auto next = object.value("next_cursor").toInteger();
        if (append && next >= cursor_) {
            set_status("服务返回的分页游标未前进。", true);
            update_controls();
            return;
        }
        if (!append) clear_requests();
        const auto page = requests.toArray();
        if (!append) recent_requests_ = page;
        if (append) has_loaded_history_ = true;
        append_requests(page);
        cursor_ = next;
        set_status(!success_message.isEmpty() ? success_message : requests_->count() == 0 ? "暂无需求。" : QString());
        update_controls();
    });
}

void CustomerPage::refresh_recent_requests() {
    if (!WebWindow::is_active_page(this) || has_loaded_history_ || active_reply_ || refresh_reply_
        || QApplication::activeModalWidget() || WebWindow::has_active_dialog()) return;
    const auto token = owner_mode_ ? owner_token_ : device_token_;
    if (service_.isEmpty() || token.isEmpty()) return;

    const auto path = owner_mode_ ? QString("/team/requests") : QString("/customer/requests");
    auto* reply = network_.get(customer_request(service_, path, token, owner_mode_));
    refresh_reply_ = reply;
    connect(reply, &QNetworkReply::finished, this, [this, reply] {
        const auto object = QJsonDocument::fromJson(reply->readAll()).object();
        const auto error = reply_error(*reply, object);
        reply->deleteLater();
        if (refresh_reply_ != reply) return;
        refresh_reply_.clear();
        if (!error.isEmpty() || !WebWindow::is_active_page(this) || active_reply_ || has_loaded_history_
            || QApplication::activeModalWidget() || WebWindow::has_active_dialog()
            || !object.value("requests").isArray()) return;

        const auto page = object.value("requests").toArray();
        if (page == recent_requests_) return;
        auto* scroll_bar = scroll_->verticalScrollBar();
        const auto position = scroll_bar->value();
        const bool empty = requests_->count() == 0;
        clear_requests();
        recent_requests_ = page;
        cursor_ = object.value("next_cursor").toInteger();
        append_requests(page);
        requests_->activate();
        scroll_bar->setValue(position);
        if (empty && status_->text() == "暂无需求。") set_status({});
        update_controls();
    });
}

QWidget* CustomerPage::request_card(const QJsonObject& request) {
    auto* card = new QFrame(this);
    card->setObjectName("taskCard");
    auto* layout = new QVBoxLayout(card);
    const auto status = request.value("status").toString();
    const auto message = request.value("message").toString();
    const auto request_id = request.value("request_id").toString();
    const auto rounds = request.value("clarifications").toArray();
    const auto latest_id = rounds.isEmpty() ? QString{}
        : rounds.last().toObject().value("clarification_id").toString();
    QString clarification_context;
    for (const auto& entry : rounds) {
        const auto round = entry.toObject();
        const auto question = round.value("question").toString();
        const auto answer = round.value("answer").toString();
        if (question.isEmpty()) continue;
        if (!answer.isEmpty()) {
            clarification_context += "\n\n补充问题：" + question + "\n需求方回复：" + answer;
        }
    }
    const auto result = request.value("result").toString();

    if (owner_mode_) {
        const auto task = request.value("task_id").toString();
        auto task_ids = request.value("task_ids").toArray();
        if (task_ids.isEmpty() && !task.isEmpty()) task_ids.append(task);
        const auto progress = request.value("task_progress").toObject();
        for (const auto& entry : task_ids) {
            const auto task_id = entry.toString();
            if (task_id.isEmpty()) continue;
            auto* detail = new QPushButton("查看任务 " + task_id, card);
            connect(detail, &QPushButton::clicked, this, [this, task_id] {
                if (owner_mode_ && !owner_token_.isEmpty()) open_task_(task_id);
            });
            layout->addWidget(detail, 0, Qt::AlignLeft);
        }
        if (!request_id.isEmpty() && !progress.isEmpty() && status == "in_progress"
            && request.value("task_lifecycle").toString() == "open") {
            auto* cancel = new QPushButton("取消任务计划…", card);
            cancel->setProperty("dangerAction", true);
            connect(cancel, &QPushButton::clicked, this, [this, request_id] { cancel_plan(request_id); });
            layout->addWidget(cancel, 0, Qt::AlignLeft);
        }
        if (task_ids.isEmpty() && !request_id.isEmpty() && status == "received") {
            if (rounds.size() < max_clarifications) {
                auto* ask = new QPushButton("请需求方补充…", card);
                connect(ask, &QPushButton::clicked, this, [this, request_id, latest_id] {
                    ask_clarification(request_id, latest_id);
                });
                layout->addWidget(ask, 0, Qt::AlignLeft);
            }
            const auto task_brief = message.size() + clarification_context.size() <= 4000
                ? message + clarification_context : message;
            auto* dispatch = new QPushButton("派发此需求…", card);
            dispatch->setProperty("primaryAction", true);
            connect(dispatch, &QPushButton::clicked, this, [this, request_id, task_brief, latest_id] {
                if (!active_reply_ && owner_mode_) dispatch_(request_id, task_brief, latest_id);
            });
            layout->addWidget(dispatch, 0, Qt::AlignLeft);
            auto* link = new QPushButton("关联已派发任务…", card);
            connect(link, &QPushButton::clicked, this, [this, request_id] { link_request(request_id); });
            layout->addWidget(link, 0, Qt::AlignLeft);
        } else if (result.isEmpty() && request.value("task_state").toString() == "accepted"
                   && request.value("task_lifecycle").toString() == "done") {
            auto* relay = new QPushButton("转达验收结果…", card);
            relay->setProperty("primaryAction", true);
            connect(relay, &QPushButton::clicked, this, [this, request_id] { relay_result(request_id); });
            layout->addWidget(relay, 0, Qt::AlignLeft);
        }
    }
    return card;
}

void CustomerPage::send_chat_message(const QJsonObject& event) {
    const auto client_id = event.value("clientId").toString();
    if (client_id.isEmpty() || client_id.size() > 128
        || event.value("scope").toString() != QString::number(chat_scope_)) return;
    auto reject = [this, &client_id](const QString& message) {
        submission_ = {{"clientId", client_id}, {"success", false}};
        set_status(message, true);
    };
    if (active_reply_ || owner_mode_ || device_token_.isEmpty() || service_.isEmpty()) {
        reject("暂时无法发送。请检查设备配对或等待当前操作完成。");
        return;
    }
    const auto message = event.value("text").toString().trimmed();
    const auto thread_id = event.value("threadId").toString();
    if (!thread_id.isEmpty()) {
        const auto request = conversation_requests_.value(thread_id);
        const auto clarifications = request.value("clarifications").toArray();
        const auto pending = clarifications.isEmpty() ? QJsonObject{} : clarifications.last().toObject();
        const auto clarification_id = pending.value("clarification_id").toString();
        if (request.value("status") != "needs_clarification" || !pending.value("answer").isNull()
            || clarification_id.isEmpty() || clarification_id != event.value("clarificationId").toString()) {
            reject("这条会话当前没有待回复的补充问题。");
            return;
        }
        if (message.isEmpty() || message.size() > max_clarification_length) {
            reject("补充信息须为 1 到 2000 字。");
            return;
        }
        send_request("/customer/requests/answer", {{"request_id", thread_id}, {"clarification_id", clarification_id},
                     {"answer", message}}, "补充信息已发送。", {}, client_id);
        return;
    }
    const auto mode = event.value("mode").toString();
    if (mode != "captain" && mode != "swarm") {
        reject("请选择协作模式。");
        return;
    }
    if (message.isEmpty() || message.size() > 4000) {
        reject("需求内容须为 1 到 4000 字。");
        return;
    }
    const QJsonObject fingerprint{{"service", service_.toString()}, {"account", account_}, {"message", message},
                                  {"collaboration_mode", mode}};
    const auto key = pending_id_key("pendingRequest", fingerprint);
    const auto request_id = load_or_create_pending_id(key);
    if (request_id.isEmpty()) {
        reject("无法保存此需求的重试编号。");
        return;
    }
    send_request("/customer/requests", {{"request_id", request_id}, {"message", message}, {"collaboration_mode", mode}},
                 "需求已发送。", key, client_id);
}

void CustomerPage::ask_clarification(const QString& request_id, const QString& latest_clarification_id) {
    if (active_reply_ || !owner_mode_ || owner_token_.isEmpty()) return;
    bool confirmed = false;
    const auto question = WebWindow::multi_line_text(this, "请需求方补充", "需要需求方补充哪些信息？",
        {}, &confirmed).trimmed();
    if (!confirmed) return;
    if (question.isEmpty() || question.size() > max_clarification_length) {
        set_status("补充问题须为 1 到 2000 字。", true);
        return;
    }
    const auto expected_id = latest_clarification_id.isEmpty() ? QJsonValue(QJsonValue::Null)
                                                                : QJsonValue(latest_clarification_id);
    const QJsonObject fingerprint{{"service", service_.toString()}, {"request_id", request_id},
                                  {"expected_clarification_id", expected_id}, {"question", question}};
    const auto key = pending_id_key("pendingClarification", fingerprint);
    const auto clarification_id = load_or_create_pending_id(key);
    if (clarification_id.isEmpty()) {
        set_status("无法保存此补充问题的重试编号。", true);
        return;
    }
    send_request("/team/requests/clarify", {{"request_id", request_id}, {"clarification_id", clarification_id},
                 {"expected_clarification_id", expected_id}, {"question", question}}, "已请需求方补充信息。", key);
}

void CustomerPage::link_request(const QString& request_id) {
    if (active_reply_ || !owner_mode_ || owner_token_.isEmpty()) return;
    bool confirmed = false;
    const auto task = WebWindow::text(this, "关联已派发任务", "任务页派发后显示的任务 ID",
        QLineEdit::Normal, {}, &confirmed).trimmed();
    if (!confirmed) return;
    if (task.isEmpty() || task.size() > 128) {
        set_status("请输入有效的任务 ID。", true);
        return;
    }
    send_request("/team/requests/link", {{"request_id", request_id}, {"task_id", task}}, "需求和任务已关联。");
}

void CustomerPage::cancel_plan(const QString& request_id) {
    if (active_reply_ || !owner_mode_ || owner_token_.isEmpty()) return;
    const auto service = service_;
    const auto account = account_;
    const auto token = owner_token_;
    const auto choice = WebWindow::question(this, "取消任务计划",
        "停止这项需求的所有未完成任务和正在执行的子任务？已验收的结果会保留。",
        QMessageBox::Yes | QMessageBox::No, QMessageBox::No);
    if (choice != QMessageBox::Yes || !owner_mode_ || service_ != service || account_ != account
        || owner_token_ != token) return;
    send_request("/team/requests/plan/cancel", {{"request_id", request_id}}, "任务计划已取消。");
}

void CustomerPage::relay_result(const QString& request_id) {
    if (active_reply_ || !owner_mode_ || owner_token_.isEmpty()) return;
    bool confirmed = false;
    const auto message = WebWindow::multi_line_text(this, "转达验收结果", "写给需求方的回复",
        {}, &confirmed).trimmed();
    if (!confirmed) return;
    if (message.isEmpty() || message.size() > 8000) {
        set_status("回复内容须为 1 到 8000 字。", true);
        return;
    }
    send_request("/team/requests/relay", {{"request_id", request_id}, {"message", message}}, "已转达验收结果。");
}

void CustomerPage::send_request(const QString& path, QJsonObject body, const QString& success_message,
                                const QString& pending_key, const QString& client_id) {
    const auto token = owner_mode_ ? owner_token_ : device_token_;
    if (service_.isEmpty() || token.isEmpty() || active_reply_) return;
    auto* reply = network_.post(customer_request(service_, path, token, owner_mode_),
        QJsonDocument(body).toJson(QJsonDocument::Compact));
    active_reply_ = reply;
    set_status("正在提交…");
    update_controls();
    connect(reply, &QNetworkReply::finished, this, [this, reply, success_message, pending_key, client_id] {
        const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        const auto object = QJsonDocument::fromJson(reply->readAll()).object();
        const auto error = reply_error(*reply, object);
        reply->deleteLater();
        if (active_reply_ != reply) return;
        active_reply_.clear();
        const auto request = object.value("request").toObject();
        if (!error.isEmpty() || request.isEmpty()) {
            const auto hint = status == 409 ? QString("请刷新需求后核对当前状态。") : QString{};
            if (!client_id.isEmpty()) submission_ = {{"clientId", client_id}, {"success", false}};
            set_status("提交失败。" + error + hint, true);
            update_controls();
            return;
        }
        if (!pending_key.isEmpty()) {
            QSettings settings;
            settings.remove(pending_key);
        }
        if (!client_id.isEmpty()) {
            submission_ = {{"clientId", client_id}, {"success", true}};
            selected_conversation_ = request.value("request_id").toString();
            if (conversation_requests_.contains(selected_conversation_)) {
                conversation_requests_.insert(selected_conversation_, request);
            } else {
                append_requests(QJsonArray{request});
                if (conversation_ids_.removeOne(selected_conversation_)) conversation_ids_.prepend(selected_conversation_);
            }
        }
        read_requests(false, success_message);
    });
}
