#include "customer_page.hpp"

#include <QCryptographicHash>
#include <QDateTime>
#include <QFrame>
#include <QInputDialog>
#include <QJsonArray>
#include <QJsonDocument>
#include <QLabel>
#include <QLineEdit>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QPushButton>
#include <QScrollArea>
#include <QSettings>
#include <QUrlQuery>
#include <QUuid>
#include <QVBoxLayout>

#include <utility>

namespace {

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

QString request_status(const QString& state) {
    if (state == "received") return "已收件";
    if (state == "in_progress") return "处理中";
    if (state == "completed") return "已收到结果";
    if (state == "canceled") return "已取消";
    return "状态未知";
}

QLabel* text_label(const QString& text, QWidget* parent) {
    auto* label = new QLabel(text, parent);
    label->setTextFormat(Qt::PlainText);
    label->setWordWrap(true);
    label->setTextInteractionFlags(Qt::TextSelectableByMouse);
    return label;
}

}  // namespace

CustomerPage::CustomerPage(QNetworkAccessManager& network, DispatchRequest dispatch, QWidget* parent)
    : QFrame(parent), network_(network), dispatch_(std::move(dispatch)) {
    setObjectName("page");
    auto* layout = new QVBoxLayout(this);
    layout->setContentsMargins(28, 28, 28, 28);
    layout->setSpacing(12);
    auto* title = new QLabel("客服", this);
    title->setObjectName("pageTitle");
    layout->addWidget(title);

    actions_ = new QBoxLayout(QBoxLayout::LeftToRight);
    submit_ = new QPushButton("提交需求…", this);
    refresh_ = new QPushButton("刷新需求", this);
    mode_ = new QPushButton("处理需求", this);
    actions_->addWidget(submit_);
    actions_->addWidget(refresh_);
    actions_->addWidget(mode_);
    actions_->addStretch();
    layout->addLayout(actions_);

    status_ = text_label({}, this);
    status_->setObjectName("muted");
    layout->addWidget(status_);
    auto* scroll = new QScrollArea(this);
    scroll->setWidgetResizable(true);
    scroll->setFrameShape(QFrame::NoFrame);
    auto* body = new QWidget(scroll);
    requests_ = new QVBoxLayout(body);
    requests_->setContentsMargins(0, 0, 0, 0);
    requests_->setAlignment(Qt::AlignTop);
    scroll->setWidget(body);
    layout->addWidget(scroll, 1);
    next_ = new QPushButton("加载更早的需求", this);
    layout->addWidget(next_, 0, Qt::AlignLeft);

    connect(submit_, &QPushButton::clicked, this, [this] { submit_request(); });
    connect(refresh_, &QPushButton::clicked, this, [this] { refresh(); });
    connect(next_, &QPushButton::clicked, this, [this] { read_requests(true); });
    connect(mode_, &QPushButton::clicked, this, [this] {
        owner_mode_ = !owner_mode_;
        clear_requests();
        refresh();
    });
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
    clear_requests();
    if (isVisible()) refresh();
    else update_controls();
}

void CustomerPage::clear_requests() {
    cursor_ = 0;
    while (auto* item = requests_->takeAt(0)) {
        if (auto* widget = item->widget()) widget->deleteLater();
        delete item;
    }
}

void CustomerPage::update_controls() {
    const bool ready = !service_.isEmpty() && active_reply_.isNull();
    submit_->setVisible(!owner_mode_);
    submit_->setEnabled(ready && !device_token_.isEmpty());
    refresh_->setEnabled(ready && !(owner_mode_ ? owner_token_ : device_token_).isEmpty());
    mode_->setText(owner_mode_ ? "查看我的需求" : "处理需求");
    mode_->setVisible(!owner_token_.isEmpty() && !device_token_.isEmpty());
    mode_->setEnabled(ready);
    next_->setVisible(cursor_ > 0);
    next_->setEnabled(ready);
}

void CustomerPage::set_status(const QString& message, bool error) {
    status_->setText(message);
    status_->setStyleSheet(error ? "color: #a12828;" : QString());
}

void CustomerPage::refresh() {
    read_requests(false);
}

void CustomerPage::set_compact(bool compact) {
    actions_->setDirection(compact ? QBoxLayout::TopToBottom : QBoxLayout::LeftToRight);
    for (auto* button : {submit_, refresh_, mode_, next_}) button->setMinimumHeight(compact ? 42 : 0);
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
        for (const auto& entry : requests.toArray()) {
            if (entry.isObject()) requests_->addWidget(request_card(entry.toObject()));
        }
        cursor_ = next;
        set_status(!success_message.isEmpty() ? success_message : requests_->count() == 0 ? "暂无需求。" : QString());
        update_controls();
    });
}

QWidget* CustomerPage::request_card(const QJsonObject& request) {
    auto* card = new QFrame(this);
    card->setObjectName("taskCard");
    auto* layout = new QVBoxLayout(card);
    const auto date = QDateTime::fromMSecsSinceEpoch(request.value("created_at").toInteger()).toLocalTime();
    auto* state = text_label(QString("%1 · %2").arg(request_status(request.value("status").toString()),
        date.toString("yyyy-MM-dd HH:mm")), card);
    state->setObjectName("cardTitle");
    layout->addWidget(state);
    layout->addWidget(text_label(request.value("message").toString(), card));
    const auto result = request.value("result").toString();
    if (!result.isEmpty()) layout->addWidget(text_label("客服回复\n" + result, card));

    if (owner_mode_) {
        const auto request_id = request.value("request_id").toString();
        const auto task = request.value("task_id").toString();
        if (!task.isEmpty()) layout->addWidget(text_label("关联任务：" + task, card));
        if (task.isEmpty() && !request_id.isEmpty()) {
            const auto message = request.value("message").toString();
            auto* dispatch = new QPushButton("派发此需求…", card);
            connect(dispatch, &QPushButton::clicked, this, [this, request_id, message] {
                if (!active_reply_ && owner_mode_) dispatch_(request_id, message);
            });
            layout->addWidget(dispatch, 0, Qt::AlignLeft);
            auto* link = new QPushButton("关联已派发任务…", card);
            connect(link, &QPushButton::clicked, this, [this, request_id] { link_request(request_id); });
            layout->addWidget(link, 0, Qt::AlignLeft);
        } else if (result.isEmpty() && request.value("task_state").toString() == "accepted"
                   && request.value("task_lifecycle").toString() == "done") {
            auto* relay = new QPushButton("转达验收结果…", card);
            connect(relay, &QPushButton::clicked, this, [this, request_id] { relay_result(request_id); });
            layout->addWidget(relay, 0, Qt::AlignLeft);
        }
    }
    return card;
}

void CustomerPage::submit_request() {
    if (active_reply_ || owner_mode_ || device_token_.isEmpty()) return;
    bool confirmed = false;
    const auto message = QInputDialog::getMultiLineText(this, "提交需求", "描述你希望团队完成的工作",
        {}, &confirmed).trimmed();
    if (!confirmed) return;
    if (message.isEmpty() || message.size() > 4000) {
        set_status("需求内容须为 1 到 4000 字。", true);
        return;
    }
    const QJsonObject fingerprint{{"service", service_.toString()}, {"account", account_}, {"message", message}};
    const auto hash = QCryptographicHash::hash(QJsonDocument(fingerprint).toJson(QJsonDocument::Compact),
        QCryptographicHash::Sha256).toHex();
    const auto key = "coordination/pendingRequest/" + QString::fromLatin1(hash);
    QSettings settings;
    auto request_id = settings.value(key).toString();
    if (request_id.isEmpty()) {
        request_id = QUuid::createUuid().toString(QUuid::WithoutBraces);
        settings.setValue(key, request_id);
        settings.sync();
        if (settings.status() != QSettings::NoError) {
            set_status("无法保存此需求的重试编号。", true);
            return;
        }
    }
    send_request("/customer/requests", {{"request_id", request_id}, {"message", message}}, "需求已提交。", key);
}

void CustomerPage::link_request(const QString& request_id) {
    if (active_reply_ || !owner_mode_ || owner_token_.isEmpty()) return;
    bool confirmed = false;
    const auto task = QInputDialog::getText(this, "关联已派发任务", "任务页派发后显示的任务 ID",
        QLineEdit::Normal, {}, &confirmed).trimmed();
    if (!confirmed) return;
    if (task.isEmpty() || task.size() > 128) {
        set_status("请输入有效的任务 ID。", true);
        return;
    }
    send_request("/team/requests/link", {{"request_id", request_id}, {"task_id", task}}, "需求和任务已关联。");
}

void CustomerPage::relay_result(const QString& request_id) {
    if (active_reply_ || !owner_mode_ || owner_token_.isEmpty()) return;
    bool confirmed = false;
    const auto message = QInputDialog::getMultiLineText(this, "转达验收结果", "写给需求方的回复",
        {}, &confirmed).trimmed();
    if (!confirmed) return;
    if (message.isEmpty() || message.size() > 8000) {
        set_status("回复内容须为 1 到 8000 字。", true);
        return;
    }
    send_request("/team/requests/relay", {{"request_id", request_id}, {"message", message}}, "已转达验收结果。");
}

void CustomerPage::send_request(const QString& path, QJsonObject body, const QString& success_message,
                                const QString& pending_key) {
    const auto token = owner_mode_ ? owner_token_ : device_token_;
    if (service_.isEmpty() || token.isEmpty() || active_reply_) return;
    auto* reply = network_.post(customer_request(service_, path, token, owner_mode_),
        QJsonDocument(body).toJson(QJsonDocument::Compact));
    active_reply_ = reply;
    set_status("正在提交…");
    update_controls();
    connect(reply, &QNetworkReply::finished, this, [this, reply, success_message, pending_key] {
        const auto object = QJsonDocument::fromJson(reply->readAll()).object();
        const auto error = reply_error(*reply, object);
        reply->deleteLater();
        if (active_reply_ != reply) return;
        active_reply_.clear();
        if (!error.isEmpty() || !object.value("request").isObject()) {
            set_status("提交失败。" + error, true);
            update_controls();
            return;
        }
        if (!pending_key.isEmpty()) {
            QSettings settings;
            settings.remove(pending_key);
        }
        read_requests(false, success_message);
    });
}
