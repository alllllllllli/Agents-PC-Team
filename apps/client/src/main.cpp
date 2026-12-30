#include "customer_page.hpp"
#include "device_credentials.hpp"
#include "local_sessions.hpp"
#include "session_index_sync.hpp"

#include <QApplication>
#include <QByteArray>
#include <QBoxLayout>
#include <QComboBox>
#include <QCryptographicHash>
#include <QDateTime>
#include <QDesktopServices>
#include <QDialog>
#include <QDir>
#ifdef Q_OS_ANDROID
#include <QFileDialog>
#endif
#include <QFutureWatcher>
#include <QFont>
#include <QFormLayout>
#include <QFrame>
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QHBoxLayout>
#include <QInputDialog>
#include <QLabel>
#include <QLineEdit>
#include <QMainWindow>
#include <QMessageBox>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QPushButton>
#include <QPointer>
#include <QRegularExpression>
#include <QResizeEvent>
#include <QScrollArea>
#include <QSettings>
#include <QStandardPaths>
#include <QStackedWidget>
#include <QStringList>
#include <QTimer>
#include <QTextEdit>
#include <QTreeWidget>
#include <QUrl>
#include <QUrlQuery>
#include <QUuid>
#include <QVBoxLayout>
#include <QWidget>
#include <QtConcurrent/QtConcurrentRun>

#include <array>

namespace {

QString team_status_text(const QString& status) {
    if (status == "online") return "在线";
    if (status == "idle") return "空闲";
    if (status == "working") return "工作中";
    if (status == "waiting") return "等待回复";
    if (status == "blocked") return "遇到问题";
    if (status == "offline") return "离线";
    return "未知";
}

QString lifecycle_text(const QString& lifecycle) {
    if (lifecycle == "open") return "待处理";
    if (lifecycle == "claimed") return "已接手";
    if (lifecycle == "working") return "进行中";
    if (lifecycle == "blocked") return "受阻";
    if (lifecycle == "done") return "已完成";
    if (lifecycle == "canceled") return "已取消";
    return QString("未知状态（%1）").arg(lifecycle);
}

QString team_role_text(const QString& role) {
    if (role == "lead") return "主 Agent";
    if (role == "member") return "固定成员";
    if (role == "subagent") return "临时子 Agent";
    return "成员";
}

QString assignment_state_text(const QString& state) {
    if (state == "assigned") return "等待设备认领";
    if (state == "running") return "设备执行中";
    if (state == "review") return "等待主 Agent 验收";
    if (state == "accepted") return "已验收";
    return state;
}

QString local_device_platform() {
#ifdef Q_OS_ANDROID
    return "android";
#else
    return "windows";
#endif
}

QString device_platform_label(const QString& platform) {
    if (platform == "android") return "Android";
    if (platform == "windows") return "Windows";
    return platform;
}

QUrl device_service_url(const QString& address) {
    auto url = QUrl(address.trimmed());
    const auto host = url.host();
    const auto scheme = url.scheme();
    if (!url.isValid() || host.isEmpty() || !url.userInfo().isEmpty()
        || (scheme != "https" && scheme != "http")) return {};
    if (scheme == "http" && host != "localhost" && host != "127.0.0.1" && host != "::1") {
        return {};
    }
    url.setPath(QString());
    url.setQuery(QString());
    url.setFragment(QString());
    return url;
}

QNetworkRequest device_request(QUrl service, const QString& path, const QByteArray& token = {}) {
    service.setPath(path);
    QNetworkRequest request(service);
    request.setTransferTimeout(10000);
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    request.setRawHeader("Accept", "application/json");
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    if (!token.isEmpty()) request.setRawHeader("x-team-device-token", token);
    return request;
}

QNetworkRequest task_request(const QUrl& service, const QString& path, const QByteArray& token) {
    auto request = device_request(service, path);
    if (!token.isEmpty()) request.setRawHeader("x-team-token", token);
    return request;
}

struct DeviceReply {
    QJsonObject body;
    QString error;
};

DeviceReply read_device_reply(QNetworkReply* reply) {
    const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    const auto document = QJsonDocument::fromJson(reply->readAll());
    const auto response = document.object();
    const bool success = reply->error() == QNetworkReply::NoError && status >= 200 && status < 300;
    QString error;
    if (!success) {
        error = response.value("error").toObject().value("message").toString();
        if (error.isEmpty()) {
            error = status > 0 ? QString("HTTP %1").arg(status) : reply->errorString();
        }
    } else if (!document.isObject() || response.value("ok") == QJsonValue(false)) {
        error = "服务返回无效数据。";
    }
    reply->deleteLater();
    return {response, error};
}

QList<QPair<QString, QString>> assignment_members(const QJsonObject& roster, const QString& excluded = {}) {
    QHash<QString, QString> device_names;
    for (const auto& item : roster.value("devices").toArray()) {
        const auto device = item.toObject();
        const auto id = device.value("device_id").toString();
        if (!id.isEmpty()) device_names.insert(id, device.value("name").toString(id));
    }
    QList<QPair<QString, QString>> choices;
    for (const auto& item : roster.value("agents").toArray()) {
        const auto agent = item.toObject();
        const auto id = agent.value("agent_id").toString();
        const auto role = agent.value("role").toString();
        const auto device = agent.value("device_id").toString();
        if ((role == "member" || role == "subagent") && !agent.value("temporary").toBool()
            && !id.isEmpty() && id != excluded
            && device_names.contains(device)) {
            choices.append({id, QString("%1 · %2").arg(agent.value("name").toString(id), device_names.value(device))});
        }
    }
    return choices;
}

class TeamClientWindow final : public QMainWindow {
public:
    TeamClientWindow() : network_(new QNetworkAccessManager(this)) {
        setWindowTitle("Agents-PC Team");
        resize(1120, 780);

        auto* root = new QWidget(this);
        auto* layout = new QHBoxLayout(root);
        layout->setContentsMargins(16, 16, 16, 16);
        layout->setSpacing(16);

        auto* navigation = new QFrame(root);
        navigation_ = navigation;
        navigation->setObjectName("navigation");
        navigation->setMinimumWidth(210);
        navigation->setMaximumWidth(280);
        auto* navigation_layout = new QVBoxLayout(navigation);
        navigation_layout->setContentsMargins(18, 22, 18, 18);
        navigation_layout->setSpacing(10);

        auto* title = new QLabel("Agents-PC Team", navigation);
        QFont title_font = title->font();
        title_font.setPointSize(16);
        title_font.setWeight(QFont::DemiBold);
        title->setFont(title_font);

        service_status_ = new QLabel("任务服务状态未验证", navigation);
        service_status_->setObjectName("muted");
        navigation_layout->addWidget(title);
        navigation_layout->addWidget(service_status_);
        navigation_layout->addSpacing(22);

        pages_ = new QStackedWidget(root);
        add_page_navigation(navigation_layout, "客服", 0);
        add_page_navigation(navigation_layout, "团队", 1);
        add_page_navigation(navigation_layout, "任务", 2);
        add_page_navigation(navigation_layout, "会话", 3);
        navigation_layout->addStretch();

        customer_page_ = new CustomerPage(*network_, [this](const QString& request_id, const QString& message,
                                                           const QString& latest_clarification_id) {
            prepare_assignment(request_id, message, latest_clarification_id);
        }, pages_);
        pages_->addWidget(customer_page_);
        // The team page shares the network endpoint with the tasks page.
        auto* tasks_page = make_tasks_page();
        pages_->addWidget(make_team_page());
        pages_->addWidget(tasks_page);
        pages_->addWidget(make_sessions_page());

        auto* page_container = new QWidget(root);
        auto* page_container_layout = new QVBoxLayout(page_container);
        page_container_layout->setContentsMargins(0, 0, 0, 0);
        page_container_layout->setSpacing(8);
        mobile_page_selector_ = new QComboBox(page_container);
        mobile_page_selector_->addItems({"客服", "团队", "任务", "会话"});
        mobile_page_selector_->setMinimumHeight(42);
        mobile_page_selector_->hide();
        connect(mobile_page_selector_, qOverload<int>(&QComboBox::activated),
                this, [this](int index) { select_page(index); });
        page_container_layout->addWidget(mobile_page_selector_);
        page_container_layout->addWidget(pages_, 1);

        layout->addWidget(navigation);
        layout->addWidget(page_container, 1);
        setCentralWidget(root);
        root_layout_ = layout;
        update_responsive_layout();

        setStyleSheet(R"(
            QMainWindow, QWidget { background: #f4f5f7; color: #18212f; }
            QFrame#navigation, QFrame#page, QFrame#taskCard {
                background: #ffffff;
                border: 1px solid #e4e7ec;
                border-radius: 12px;
            }
            QLabel#muted { color: #687386; }
            QLabel#pageTitle { font-size: 22px; font-weight: 600; }
            QLabel#cardTitle { font-size: 15px; font-weight: 600; }
            QPushButton#navButton { text-align: left; padding: 12px 14px; border: 0; border-radius: 8px; background: transparent; }
            QPushButton#navButton:hover { background: #eef2f7; }
            QPushButton#navButton:checked { background: #e9efff; color: #2347a5; font-weight: 600; }
        )");

        QSettings settings;
        endpoint_input_->setText(settings.value("coordination/endpoint", "http://127.0.0.1:13090").toString());
        task_actor_input_->setText(settings.value("coordination/taskActor").toString());
        session_account_input_->setText(settings.value("sessionIndex/accountId").toString());
        session_device_input_->setText(settings.value("sessionIndex/deviceId").toString());
        connect(session_token_input_, &QLineEdit::textChanged, this, [this](const QString& token) {
            credential_endpoint_ = token.trimmed().isEmpty() ? QUrl{} : device_service_url(endpoint_input_->text());
            clear_team_roster();
            team_state_->setText(token.trimmed().isEmpty()
                ? "配对此设备，或在“会话”页输入已有设备凭证。" : "设备凭证已更新，等待刷新团队名册。");
            update_customer_connection();
        });
        connect(session_account_input_, &QLineEdit::editingFinished, this, [this] { update_customer_connection(); });
        connect(token_input_, &QLineEdit::textChanged, this, [this](const QString& token) {
            owner_credential_endpoint_ = token.trimmed().isEmpty() ? QUrl{} : device_service_url(endpoint_input_->text());
            clear_task_cards();
            set_task_state("服务密钥已更新，请刷新任务。", false);
            update_customer_connection();
        });
        connect(endpoint_input_, &QLineEdit::textChanged, this, [this] {
            clear_team_roster();
            clear_task_cards();
            set_task_state("服务地址已更新，请刷新任务。", false);
            team_state_->setText("更新服务地址后请刷新名册，或为新服务配对设备。");
            update_customer_connection();
        });
        if (const auto restored = read_paired_device(device_service_url(endpoint_input_->text()))) {
            session_account_input_->setText(restored->account_id);
            session_device_input_->setText(restored->device_id);
            session_token_input_->setText(restored->token);
            QTimer::singleShot(0, this, [this] { refresh_team_roster(false); });
        }
        auto* team_timer = new QTimer(this);
        team_timer->setInterval(20000);
        connect(team_timer, &QTimer::timeout, this, [this] { refresh_team_roster(false); });
        team_timer->start();
        set_task_state("填写协调服务地址后刷新任务。派发和验收需要拥有者写密钥。", false);
        update_customer_connection();
    }

private:
    void update_responsive_layout() {
        if (navigation_ == nullptr || mobile_page_selector_ == nullptr || root_layout_ == nullptr) return;
        const bool compact = width() < 760;
        customer_page_->set_compact(compact);
        navigation_->setVisible(!compact);
        mobile_page_selector_->setVisible(compact);
        root_layout_->setDirection(compact ? QBoxLayout::TopToBottom : QBoxLayout::LeftToRight);
        root_layout_->setContentsMargins(compact ? 8 : 16, compact ? 8 : 16,
                                         compact ? 8 : 16, compact ? 8 : 16);
        if (connection_row_ != nullptr) {
            connection_row_->setDirection(compact ? QBoxLayout::TopToBottom : QBoxLayout::LeftToRight);
            endpoint_input_->setMinimumHeight(compact ? 42 : 0);
            token_input_->setMinimumHeight(compact ? 42 : 0);
            task_actor_input_->setMinimumHeight(compact ? 42 : 0);
        }
        task_actions_->setDirection(compact ? QBoxLayout::TopToBottom : QBoxLayout::LeftToRight);
        if (identity_row_ != nullptr) {
            identity_row_->setDirection(compact ? QBoxLayout::TopToBottom : QBoxLayout::LeftToRight);
            session_account_input_->setMinimumHeight(compact ? 42 : 0);
            session_device_input_->setMinimumHeight(compact ? 42 : 0);
        }
        team_connection_row_->setDirection(compact ? QBoxLayout::TopToBottom : QBoxLayout::LeftToRight);
        for (int index = 0; index < pages_->count(); ++index) {
            if (auto* page_layout = qobject_cast<QBoxLayout*>(pages_->widget(index)->layout())) {
                page_layout->setContentsMargins(compact ? 14 : 28, compact ? 14 : 28,
                                                compact ? 14 : 28, compact ? 14 : 28);
            }
        }
    }

    void select_page(int index) {
        pages_->setCurrentIndex(index);
        if (mobile_page_selector_->currentIndex() != index) {
            mobile_page_selector_->setCurrentIndex(index);
        }
        for (std::size_t i = 0; i < navigation_buttons_.size(); ++i) {
            navigation_buttons_[i]->setChecked(static_cast<int>(i) == index);
        }
        if (index == 0) customer_page_->refresh();
        if (index == 1) refresh_team_roster(true);
        if (index == 2) load_tasks();
        if (index == 3) load_local_sessions();
    }

    void add_page_navigation(QVBoxLayout* layout, const QString& label, int index) {
        auto* button = new QPushButton(label, this);
        button->setObjectName("navButton");
        button->setCheckable(true);
        button->setChecked(index == 0);
        button->setMinimumHeight(48);
        navigation_buttons_[static_cast<std::size_t>(index)] = button;
        connect(button, &QPushButton::clicked, this, [this, index] {
            select_page(index);
        });
        layout->addWidget(button);
    }

    void resizeEvent(QResizeEvent* event) override {
        QMainWindow::resizeEvent(event);
        update_responsive_layout();
    }

    void update_customer_connection() {
        const auto endpoint = device_service_url(endpoint_input_->text());
        const auto device_token = endpoint == credential_endpoint_ ? session_token_input_->text().trimmed().toUtf8() : QByteArray{};
        const auto owner_token = endpoint == owner_credential_endpoint_ ? token_input_->text().trimmed().toUtf8() : QByteArray{};
        customer_page_->set_connection(endpoint, session_account_input_->text().trimmed(), device_token, owner_token);
    }

    QWidget* make_team_page() {
        auto* page = new QFrame(this);
        page->setObjectName("page");
        auto* layout = new QVBoxLayout(page);
        layout->setContentsMargins(28, 28, 28, 28);
        layout->setSpacing(12);

        auto* title = new QLabel("团队", page);
        title->setObjectName("pageTitle");
        layout->addWidget(title);

        team_connection_row_ = new QBoxLayout(QBoxLayout::LeftToRight);
        team_endpoint_input_ = new QLineEdit(page);
        team_endpoint_input_->setPlaceholderText("协调服务地址");
        team_endpoint_input_->setMinimumHeight(36);
        team_connection_row_->addWidget(team_endpoint_input_, 1);
        connect(team_endpoint_input_, &QLineEdit::textChanged, endpoint_input_, &QLineEdit::setText);
        connect(endpoint_input_, &QLineEdit::textChanged, team_endpoint_input_, &QLineEdit::setText);
        connect(team_endpoint_input_, &QLineEdit::returnPressed, this, [this] { refresh_team_roster(true); });

        auto* pair = new QPushButton("配对此设备…", page);
        pair->setMinimumHeight(36);
        connect(pair, &QPushButton::clicked, this, [this] { pair_device(); });
        team_connection_row_->addWidget(pair);
        auto* refresh = new QPushButton("刷新团队", page);
        refresh->setMinimumHeight(36);
        connect(refresh, &QPushButton::clicked, this, [this] { refresh_team_roster(true); });
        team_connection_row_->addWidget(refresh);
        auto* issue_code = new QPushButton("生成配对码…", page);
        issue_code->setMinimumHeight(36);
        connect(issue_code, &QPushButton::clicked, this, [this, issue_code] { issue_pairing_code(issue_code); });
        team_connection_row_->addWidget(issue_code);
        layout->addLayout(team_connection_row_);

        auto* add_member = new QPushButton("添加团队成员…", page);
        add_member->setMinimumHeight(36);
        connect(add_member, &QPushButton::clicked, this, [this, add_member] { prepare_team_member(add_member); });
        layout->addWidget(add_member, 0, Qt::AlignLeft);

        team_state_ = new QLabel("配对此设备，或在“会话”页输入已有设备凭证。", page);
        team_state_->setObjectName("muted");
        team_state_->setWordWrap(true);
        team_state_->setTextFormat(Qt::PlainText);
        layout->addWidget(team_state_);

        team_roster_ = new QTreeWidget(page);
        team_roster_->setColumnCount(1);
        team_roster_->setHeaderHidden(true);
        team_roster_->setRootIsDecorated(true);
        team_roster_->setItemsExpandable(true);
        team_roster_->setIndentation(14);
        team_roster_->setTextElideMode(Qt::ElideRight);
        team_roster_->hide();
        layout->addWidget(team_roster_, 1);

        team_detail_ = new QLabel(page);
        team_detail_->setWordWrap(true);
        team_detail_->setTextFormat(Qt::PlainText);
        team_detail_->setTextInteractionFlags(Qt::TextSelectableByMouse);
        open_member_task_button_ = new QPushButton("查看当前任务…", page);
        open_member_task_button_->setMinimumHeight(36);
        open_member_task_button_->hide();
        connect(open_member_task_button_, &QPushButton::clicked, this, [this] { open_member_task(); });
        revoke_device_button_ = new QPushButton("撤销设备配对…", page);
        revoke_device_button_->setMinimumHeight(36);
        revoke_device_button_->hide();
        connect(revoke_device_button_, &QPushButton::clicked, this, [this] { revoke_device(); });
        connect(team_roster_, &QTreeWidget::currentItemChanged, this,
                [this](QTreeWidgetItem* item) {
            team_detail_->setText(item ? item->data(0, Qt::UserRole + 1).toString() : QString{});
            revoke_device_button_->setVisible(item && !item->data(0, Qt::UserRole + 2).toString().isEmpty());
            open_member_task_button_->setVisible(item && !item->data(0, Qt::UserRole + 3).toString().isEmpty());
        });
        layout->addWidget(team_detail_);
        layout->addWidget(open_member_task_button_, 0, Qt::AlignLeft);
        layout->addWidget(revoke_device_button_, 0, Qt::AlignLeft);
        return page;
    }

    void clear_team_roster() {
        team_roster_->clear();
        team_roster_->hide();
        team_detail_->clear();
        open_member_task_button_->hide();
        revoke_device_button_->hide();
        roster_device_id_.clear();
    }

    void open_member_task() {
        const auto* item = team_roster_->currentItem();
        if (item == nullptr) return;
        const auto task_id = item->data(0, Qt::UserRole + 3).toString();
        if (task_id.isEmpty()) return;
        const auto endpoint = device_service_url(endpoint_input_->text());
        if (endpoint.isEmpty() || endpoint != credential_endpoint_) return;
        if (endpoint != owner_credential_endpoint_ || token_input_->text().trimmed().isEmpty()) {
            team_state_->setText("请在“任务”页输入当前服务的密钥，再返回团队查看任务详情。");
            return;
        }
        show_task_details(task_id);
    }

    void revoke_device() {
        const auto* item = team_roster_->currentItem();
        if (item == nullptr) return;
        const auto device_id = item->data(0, Qt::UserRole + 2).toString();
        const auto endpoint = device_service_url(endpoint_input_->text());
        const auto device_token = session_token_input_->text().trimmed().toUtf8();
        const auto current_device_id = roster_device_id_;
        if (device_id.isEmpty() || endpoint.isEmpty() || endpoint != credential_endpoint_ || device_token.isEmpty()) return;

        const auto owner_token = endpoint == owner_credential_endpoint_ ? token_input_->text().trimmed().toUtf8()
                                                                       : QByteArray{};
        QDialog dialog(this);
        dialog.setWindowTitle("撤销设备配对");
        QFormLayout form(&dialog);
        QLabel device(item->text(0), &dialog);
        device.setWordWrap(true);
        device.setTextFormat(Qt::PlainText);
        form.addRow("设备", &device);
        QLabel detail(device_id == current_device_id
            ? "此设备需要新的配对码才能重新连接。" : "该设备需要新的配对码才能重新连接。", &dialog);
        detail.setWordWrap(true);
        form.addRow(&detail);
        QLineEdit secret(&dialog);
        secret.setAccessibleName("拥有者服务密钥");
        secret.setEchoMode(QLineEdit::Password);
        if (owner_token.isEmpty()) form.addRow("拥有者服务密钥", &secret);
        else secret.hide();
        QPushButton cancel("取消", &dialog);
        QPushButton revoke("撤销配对", &dialog);
        revoke.setAutoDefault(false);
        revoke.setEnabled(!owner_token.isEmpty());
        form.addRow(&cancel, &revoke);
        connect(&secret, &QLineEdit::textChanged, &dialog, [&](const QString& value) {
            revoke.setEnabled(!value.trimmed().isEmpty());
        });
        connect(&cancel, &QPushButton::clicked, &dialog, &QDialog::reject);
        connect(&revoke, &QPushButton::clicked, &dialog, &QDialog::accept);
        const auto connection_matches = [this, endpoint, device_token] {
            return endpoint == device_service_url(endpoint_input_->text()) && endpoint == credential_endpoint_
                && device_token == session_token_input_->text().trimmed().toUtf8();
        };
        if (dialog.exec() != QDialog::Accepted || !connection_matches()) return;
        if (!owner_token.isEmpty() && (endpoint != owner_credential_endpoint_
            || owner_token != token_input_->text().trimmed().toUtf8())) {
            team_state_->setText("拥有者服务密钥已更改，请重新打开撤销窗口。");
            return;
        }

        const auto token = owner_token.isEmpty() ? secret.text().trimmed().toUtf8() : owner_token;
        const QJsonObject body{{"device_id", device_id}};
        revoke_device_button_->setEnabled(false);
        team_state_->setText("正在撤销设备配对…");
        auto* reply = network_->post(task_request(endpoint, "/devices/revoke", token),
                                     QJsonDocument(body).toJson(QJsonDocument::Compact));
        connect(reply, &QNetworkReply::finished, this,
                [this, endpoint, device_id, current_device_id, reply, connection_matches] {
            revoke_device_button_->setEnabled(true);
            const auto result = read_device_reply(reply);
            if (!result.error.isEmpty() || !result.body.value("revoked").toBool()
                || result.body.value("device_id").toString() != device_id) {
                if (connection_matches()) {
                    team_state_->setText(result.error.isEmpty() ? QString("无法确认设备已撤销，请刷新名册核对。")
                        : "撤销设备配对失败：" + result.error);
                }
                return;
            }

            const auto saved = read_paired_device(endpoint);
            const bool removed = !saved || saved->device_id != device_id || forget_paired_device(endpoint);
            QSettings settings;
            if (device_service_url(settings.value("coordination/endpoint").toString()) == endpoint
                && settings.value("sessionIndex/deviceId").toString() == device_id) {
                settings.remove("sessionIndex/accountId");
                settings.remove("sessionIndex/deviceId");
            }
            if (!connection_matches()) return;
            if (device_id == current_device_id) {
                session_account_input_->clear();
                session_device_input_->clear();
                session_token_input_->clear();
                team_state_->setText(removed ? QString("此设备的配对已撤销，请重新配对。")
                    : QString("配对已撤销，但系统未能删除缓存凭证。重新配对后会覆盖该凭证。"));
                return;
            }
            refresh_team_roster(true);
        });
    }

    void issue_pairing_code(QPushButton* button) {
        const auto endpoint = device_service_url(endpoint_input_->text());
        if (endpoint.isEmpty()) {
            team_state_->setText("请输入有效的协调服务地址。远程设备需要 HTTPS。");
            return;
        }

        const auto active_owner_token = token_input_->text().trimmed().toUtf8();
        const auto owner_endpoint = owner_credential_endpoint_;
        auto token = endpoint == owner_endpoint ? active_owner_token : QByteArray{};
        const auto connection_matches = [this, endpoint, owner_endpoint, active_owner_token] {
            return endpoint == device_service_url(endpoint_input_->text())
                && owner_endpoint == owner_credential_endpoint_
                && active_owner_token == token_input_->text().trimmed().toUtf8();
        };
        if (token.isEmpty()) {
            bool accepted = false;
            token = QInputDialog::getText(this, "生成配对码", "拥有者服务密钥", QLineEdit::Password,
                                          {}, &accepted).trimmed().toUtf8();
            if (!accepted) return;
            if (token.isEmpty()) {
                team_state_->setText("生成配对码需要拥有者服务密钥。");
                return;
            }
        }
        if (!connection_matches()) return;

        button->setEnabled(false);
        team_state_->setText("正在生成配对码…");
        auto* reply = network_->post(task_request(endpoint, "/devices/pair-code", token), QByteArray("{}"));
        connect(reply, &QNetworkReply::finished, this, [this, button, reply, connection_matches] {
            button->setEnabled(true);
            const auto result = read_device_reply(reply);
            if (!connection_matches()) return;
            const auto code = result.body.value("code").toString();
            const auto expires = QDateTime::fromMSecsSinceEpoch(result.body.value("expires_at").toInteger());
            if (!result.error.isEmpty() || code.isEmpty() || expires <= QDateTime::currentDateTime()) {
                team_state_->setText("生成配对码失败：" + (result.error.isEmpty()
                    ? QString("服务未返回有效配对码。") : result.error));
                return;
            }

            team_state_->setText("配对码已生成，可在另一台设备上使用。");
            QDialog dialog(this);
            dialog.setWindowTitle("一次性配对码");
            QFormLayout form(&dialog);
            QLineEdit value(code, &dialog);
            value.setAccessibleName("配对码");
            value.setReadOnly(true);
            QLabel expiration(expires.toString("yyyy-MM-dd HH:mm:ss"), &dialog);
            QPushButton close("关闭", &dialog);
            form.addRow("配对码", &value);
            form.addRow("有效期至", &expiration);
            form.addRow(&close);
            connect(&close, &QPushButton::clicked, &dialog, &QDialog::accept);
            value.selectAll();
            value.setFocus();
            dialog.exec();
        });
    }

    void prepare_team_member(QPushButton* button) {
        const auto endpoint = device_service_url(endpoint_input_->text());
        const auto device_token = session_token_input_->text().trimmed().toUtf8();
        if (endpoint.isEmpty() || endpoint != credential_endpoint_ || device_token.isEmpty()) {
            team_state_->setText("请先在此协调服务上配对设备，再添加团队成员。");
            return;
        }
        const auto owner_token = endpoint == owner_credential_endpoint_ ? token_input_->text().trimmed().toUtf8()
                                                                       : QByteArray{};
        const auto connection_matches = [this, endpoint, device_token] {
            return endpoint == credential_endpoint_ && endpoint == device_service_url(endpoint_input_->text())
                && device_token == session_token_input_->text().trimmed().toUtf8();
        };
        button->setEnabled(false);
        team_state_->setText("正在读取团队名册…");
        auto* reply = network_->get(device_request(endpoint, "/team/roster", device_token));
        connect(reply, &QNetworkReply::finished, this, [this, reply, button, endpoint, owner_token, connection_matches] {
            button->setEnabled(true);
            const auto result = read_device_reply(reply);
            if (!connection_matches()) return;
            if (!result.error.isEmpty()) {
                team_state_->setText("读取团队名册失败：" + result.error);
                return;
            }
            const auto agents = result.body.value("agents").toArray();
            QString lead_id;
            QString lead_name;
            for (const auto& entry : agents) {
                const auto agent = entry.toObject();
                if (agent.value("role").toString() != "lead") continue;
                lead_id = agent.value("agent_id").toString();
                lead_name = agent.value("name").toString(lead_id);
                break;
            }
            QDialog dialog(this);
            const bool creates_lead = lead_id.isEmpty();
            dialog.setWindowTitle(creates_lead ? "创建主 Agent" : "添加固定成员");
            QFormLayout form(&dialog);
            QLineEdit name(&dialog);
            name.setAccessibleName("成员名称");
            name.setMaxLength(120);
            form.addRow("成员名称", &name);
            QComboBox devices(&dialog);
            devices.setAccessibleName("成员设备");
            if (creates_lead) devices.addItem("暂不绑定设备", QString{});
            for (const auto& entry : result.body.value("devices").toArray()) {
                const auto device = entry.toObject();
                const auto id = device.value("device_id").toString();
                if (id.isEmpty()) continue;
                devices.addItem(QString("%1 · %2").arg(device.value("name").toString(id), id), id);
            }
            if (devices.count() == 0) {
                team_state_->setText("请先配对固定成员要使用的设备。");
                return;
            }
            if (!creates_lead) {
                auto* parent = new QLabel(lead_name, &dialog);
                parent->setTextFormat(Qt::PlainText);
                form.addRow("直属主 Agent", parent);
            }
            form.addRow("成员设备", &devices);
            QLineEdit secret(&dialog);
            secret.setAccessibleName("拥有者服务密钥");
            secret.setEchoMode(QLineEdit::Password);
            if (owner_token.isEmpty()) form.addRow("拥有者服务密钥", &secret);
            else secret.hide();
            QPushButton cancel("取消", &dialog);
            QPushButton save("创建", &dialog);
            save.setEnabled(false);
            form.addRow(&cancel, &save);
            const auto validate = [&] {
                save.setEnabled(!name.text().trimmed().isEmpty()
                    && (!owner_token.isEmpty() || !secret.text().trimmed().isEmpty()));
            };
            connect(&name, &QLineEdit::textChanged, &dialog, validate);
            connect(&secret, &QLineEdit::textChanged, &dialog, validate);
            connect(&cancel, &QPushButton::clicked, &dialog, &QDialog::reject);
            connect(&save, &QPushButton::clicked, &dialog, &QDialog::accept);
            team_state_->clear();
            if (dialog.exec() != QDialog::Accepted || !connection_matches()) return;

            const auto agent_id = QUuid::createUuid().toString(QUuid::WithoutBraces);
            QJsonObject body{{"agent_id", agent_id}, {"name", name.text().trimmed()},
                             {"role", creates_lead ? "lead" : "member"}};
            const auto device_id = devices.currentData().toString();
            if (!device_id.isEmpty()) body.insert("device_id", device_id);
            if (!creates_lead) body.insert("parent_agent_id", lead_id);
            const auto token = owner_token.isEmpty() ? secret.text().trimmed().toUtf8() : owner_token;
            if (!owner_token.isEmpty() && (endpoint != owner_credential_endpoint_
                || owner_token != token_input_->text().trimmed().toUtf8())) {
                team_state_->setText("拥有者服务密钥已更改，请重新打开添加窗口。");
                return;
            }
            button->setEnabled(false);
            team_state_->setText("正在添加团队成员…");
            auto* write_reply = network_->post(task_request(endpoint, "/team/agents/upsert", token),
                QJsonDocument(body).toJson(QJsonDocument::Compact));
            connect(write_reply, &QNetworkReply::finished, this,
                    [this, button, write_reply, agent_id, connection_matches] {
                button->setEnabled(true);
                const auto outcome = read_device_reply(write_reply);
                if (!connection_matches()) return;
                if (!outcome.error.isEmpty() || outcome.body.value("agent_id").toString() != agent_id) {
                    const auto message = QString("无法确认成员已添加，请刷新名册核对。");
                    team_state_->setText(outcome.error.isEmpty() ? message : message + '\n' + outcome.error);
                    return;
                }
                refresh_team_roster(true);
            });
        });
    }

    void pair_device() {
        if (pairing_in_progress_) return;
        const auto endpoint = device_service_url(endpoint_input_->text());
        if (endpoint.isEmpty()) {
            team_state_->setText("请输入有效的协调服务地址。远程设备需要 HTTPS。");
            return;
        }

        QDialog dialog(this);
        dialog.setWindowTitle("设备配对");
        QFormLayout form(&dialog);
        QLineEdit name(device_platform_label(local_device_platform()) + " 设备", &dialog);
        name.setMaxLength(120);
        QLineEdit code(&dialog);
        code.setEchoMode(QLineEdit::Password);
        code.setPlaceholderText("由服务拥有者生成");
        QPushButton submit("配对", &dialog);
        QPushButton cancel("取消", &dialog);
        submit.setEnabled(false);
        submit.setDefault(true);
        form.addRow("设备名称", &name);
        form.addRow("一次性配对码", &code);
        form.addRow(&cancel, &submit);
        const auto validate = [&] {
            submit.setEnabled(!name.text().trimmed().isEmpty() && !code.text().trimmed().isEmpty());
        };
        connect(&name, &QLineEdit::textChanged, &dialog, validate);
        connect(&code, &QLineEdit::textChanged, &dialog, validate);
        connect(&submit, &QPushButton::clicked, &dialog, &QDialog::accept);
        connect(&cancel, &QPushButton::clicked, &dialog, &QDialog::reject);
        code.setFocus();
        if (dialog.exec() != QDialog::Accepted) return;

        const QJsonObject body{
            {"name", name.text().trimmed()}, {"code", code.text().trimmed()},
            {"platform", local_device_platform()},
        };
        pairing_in_progress_ = true;
        team_endpoint_input_->setReadOnly(true);
        endpoint_input_->setReadOnly(true);
        clear_team_roster();
        team_state_->setText("正在配对此设备…");
        auto* reply = network_->post(device_request(endpoint, "/devices/pair"),
                                     QJsonDocument(body).toJson(QJsonDocument::Compact));
        connect(reply, &QNetworkReply::finished, this, [this, reply, endpoint] {
            pairing_in_progress_ = false;
            team_endpoint_input_->setReadOnly(false);
            endpoint_input_->setReadOnly(false);
            const auto result = read_device_reply(reply);
            const auto account_id = result.body.value("account_id").toString();
            const auto device_id = result.body.value("device_id").toString();
            const auto token = result.body.value("token").toString();
            if (!result.error.isEmpty() || account_id.isEmpty() || device_id.isEmpty() || token.isEmpty()) {
                team_state_->setText("配对失败：" + (result.error.isEmpty()
                    ? QString("服务未返回完整的设备凭证。") : result.error));
                return;
            }
            session_account_input_->setText(account_id);
            session_device_input_->setText(device_id);
            session_token_input_->setText(token);
            credential_endpoint_ = endpoint;
            update_customer_connection();
            QSettings settings;
            settings.setValue("coordination/endpoint", endpoint_input_->text().trimmed());
            settings.setValue("sessionIndex/accountId", account_id);
            settings.setValue("sessionIndex/deviceId", device_id);
#if defined(Q_OS_WIN) || defined(Q_OS_ANDROID)
            if (!save_paired_device(endpoint, {account_id, device_id, token})) {
                QMessageBox::information(this, "设备已配对", "系统未能保存设备凭证。关闭应用后需要重新连接。");
            }
#endif
            refresh_team_roster(true);
        });
    }

    void refresh_team_roster(bool requested) {
        if (pairing_in_progress_) return;
        if (roster_request_in_progress_) {
            roster_refresh_pending_ |= requested;
            return;
        }
        const auto endpoint = device_service_url(endpoint_input_->text());
        const auto token = session_token_input_->text().trimmed().toUtf8();
        if (endpoint.isEmpty() || token.isEmpty() || endpoint != credential_endpoint_) {
            if (requested) {
                clear_team_roster();
                team_state_->setText("输入协调服务地址后配对此设备，或在“会话”页输入该服务的设备凭证。");
            }
            return;
        }

        const auto still_current = [this, endpoint, token] {
            return !pairing_in_progress_ && endpoint == device_service_url(endpoint_input_->text())
                && token == session_token_input_->text().trimmed().toUtf8();
        };
        roster_request_in_progress_ = true;
        if (requested) team_state_->setText("正在刷新团队名册…");
        auto* heartbeat = network_->post(device_request(endpoint, "/devices/heartbeat", token), QByteArray("{}"));
        connect(heartbeat, &QNetworkReply::finished, this, [this, heartbeat, endpoint, token, still_current] {
            const auto heart_result = read_device_reply(heartbeat);
            if (!still_current()) {
                finish_team_roster_refresh();
                return;
            }
            if (!heart_result.error.isEmpty()) {
                finish_team_roster_refresh();
                clear_team_roster();
                team_state_->setText("设备连接失败：" + heart_result.error);
                return;
            }
            const auto device_id = heart_result.body.value("device_id").toString();
            auto* reply = network_->get(device_request(endpoint, "/team/roster", token));
            connect(reply, &QNetworkReply::finished, this, [this, reply, still_current, device_id] {
                finish_team_roster_refresh();
                const auto result = read_device_reply(reply);
                if (!still_current()) return;
                if (!result.error.isEmpty()) {
                    clear_team_roster();
                    team_state_->setText("名册读取失败：" + result.error);
                    return;
                }
                const auto devices = result.body.value("devices");
                const auto agents = result.body.value("agents");
                if (!devices.isArray() || !agents.isArray()) {
                    clear_team_roster();
                    team_state_->setText("服务未返回有效的设备和成员名册。");
                    return;
                }
                render_team_roster(devices.toArray(), agents.toArray());
                roster_device_id_ = device_id;
            });
        });
    }

    void finish_team_roster_refresh() {
        roster_request_in_progress_ = false;
        if (roster_refresh_pending_) {
            roster_refresh_pending_ = false;
            QTimer::singleShot(0, this, [this] { refresh_team_roster(true); });
        }
    }

    void render_team_roster(const QJsonArray& devices, const QJsonArray& agents) {
        const auto previous = team_roster_->currentItem()
            ? team_roster_->currentItem()->data(0, Qt::UserRole).toString() : QString{};
        clear_team_roster();
        auto* agent_group = new QTreeWidgetItem(team_roster_, QStringList{"成员"});
        auto* device_group = new QTreeWidgetItem(team_roster_, QStringList{"设备"});
        QHash<QString, QString> device_names;
        QTreeWidgetItem* selected = nullptr;
        for (const auto& entry : devices) {
            const auto device = entry.toObject();
            const auto id = device.value("device_id").toString();
            if (id.isEmpty() || device_names.contains(id)) continue;
            const auto name = device.value("name").toString(id);
            device_names.insert(id, name);
            const auto presence = team_status_text(device.value("presence").toString());
            const auto platform = device_platform_label(device.value("platform").toString());
            auto* item = new QTreeWidgetItem(device_group, QStringList{
                QString("%1 · %2 · %3").arg(name, platform, presence)});
            const auto last_seen = device.value("last_seen_at").toInteger();
            item->setData(0, Qt::UserRole + 1, QString("设备 ID：%1\n最后在线：%2").arg(id,
                last_seen > 0 ? QDateTime::fromMSecsSinceEpoch(last_seen).toLocalTime()
                    .toString("yyyy-MM-dd HH:mm:ss") : QString("暂无在线记录")));
            item->setData(0, Qt::UserRole, "device:" + id);
            item->setData(0, Qt::UserRole + 2, id);
            if (item->data(0, Qt::UserRole).toString() == previous) selected = item;
        }

        QHash<QString, QTreeWidgetItem*> agent_items;
        for (const auto& entry : agents) {
            const auto agent = entry.toObject();
            const auto id = agent.value("agent_id").toString();
            if (id.isEmpty() || agent_items.contains(id)) continue;
            const auto name = agent.value("name").toString(id);
            const auto role = team_role_text(agent.value("role").toString());
            const auto status = team_status_text(agent.value("status").toString());
            const auto device_id = agent.value("device_id").toString();
            const auto device = device_id.isEmpty() ? QString("未分配设备") : device_names.value(device_id, device_id);
            const auto task_id = agent.value("current_task_id").toString();
            const auto task = task_id.isEmpty() ? QString("无当前任务") : task_id;
            const auto parent_task = agent.value("parent_task_id").toString();
            auto* item = new QTreeWidgetItem(agent_group, QStringList{
                QString("%1 · %2 · %3 · %4 · %5").arg(name, role, device, status, task)});
            auto details = QString("成员 ID：%1\n设备：%2\n当前任务：%3").arg(id, device, task);
            if (!parent_task.isEmpty()) details += "\n上级任务：" + parent_task;
            item->setData(0, Qt::UserRole + 1, details);
            item->setData(0, Qt::UserRole, "agent:" + id);
            item->setData(0, Qt::UserRole + 3, task_id);
            if (item->data(0, Qt::UserRole).toString() == previous) selected = item;
            agent_items.insert(id, item);
        }
        for (const auto& entry : agents) {
            const auto agent = entry.toObject();
            auto* item = agent_items.value(agent.value("agent_id").toString());
            auto* parent = agent_items.value(agent.value("parent_agent_id").toString());
            if (!item || !parent || item->parent() != agent_group) continue;
            auto* ancestor = parent;
            while (ancestor && ancestor != item) ancestor = ancestor->parent();
            if (ancestor == item) continue;
            agent_group->removeChild(item);
            parent->addChild(item);
        }
        team_roster_->expandAll();
        const bool empty = device_names.isEmpty() && agent_items.isEmpty();
        team_roster_->setVisible(!empty);
        if (selected) team_roster_->setCurrentItem(selected);
        team_state_->setText(empty ? QString("当前账号还没有设备或成员。")
            : QString("%1 台设备 · %2 名成员").arg(device_names.size()).arg(agent_items.size()));
    }

    QWidget* make_tasks_page() {
        auto* page = new QFrame(this);
        page->setObjectName("page");
        auto* layout = new QVBoxLayout(page);
        layout->setContentsMargins(28, 28, 28, 28);
        layout->setSpacing(12);

        auto* title = new QLabel("任务", page);
        title->setObjectName("pageTitle");
        auto* heading = new QLabel("协调服务任务", page);
        auto* detail = new QLabel("此页显示任务及其负责人。团队页可查看成员所属设备与在线状态。", page);
        detail->setObjectName("muted");
        detail->setWordWrap(true);

        connection_row_ = new QBoxLayout(QBoxLayout::LeftToRight);
        endpoint_input_ = new QLineEdit(page);
        endpoint_input_->setAccessibleName("协调服务地址");
        endpoint_input_->setPlaceholderText("协调服务地址，例如 http://127.0.0.1:13090");
        token_input_ = new QLineEdit(page);
        token_input_->setAccessibleName("服务密钥");
        token_input_->setPlaceholderText("服务密钥（当前进程内）");
        token_input_->setEchoMode(QLineEdit::Password);
        task_actor_input_ = new QLineEdit(page);
        task_actor_input_->setPlaceholderText("任务操作者 ID（创建者或认领人）");
        auto* refresh = new QPushButton("刷新任务", page);
        connection_row_->addWidget(endpoint_input_, 3);
        connection_row_->addWidget(token_input_, 2);
        connection_row_->addWidget(task_actor_input_, 2);
        connection_row_->addWidget(refresh);
        connect(refresh, &QPushButton::clicked, this, [this] { load_tasks(); });
        connect(endpoint_input_, &QLineEdit::returnPressed, this, [this] { load_tasks(); });
        connect(token_input_, &QLineEdit::returnPressed, this, [this] { load_tasks(); });

        task_state_ = new QLabel(page);
        task_state_->setObjectName("muted");
        task_state_->setWordWrap(true);
        task_cards_layout_ = new QVBoxLayout();
        task_cards_layout_->setSpacing(10);
        auto* task_cards = new QWidget(page);
        task_cards->setLayout(task_cards_layout_);
        auto* scroll_area = new QScrollArea(page);
        scroll_area->setWidgetResizable(true);
        scroll_area->setFrameShape(QFrame::NoFrame);
        scroll_area->setWidget(task_cards);

        layout->addWidget(title);
        layout->addSpacing(8);
        layout->addWidget(heading);
        layout->addWidget(detail);
        layout->addLayout(connection_row_);
        task_actions_ = new QBoxLayout(QBoxLayout::LeftToRight);
        auto* assign_task = new QPushButton("派发给设备…", page);
        auto* create_task = new QPushButton("新建任务", page);
        auto* claim_task = new QPushButton("认领任务 ID…", page);
        connect(assign_task, &QPushButton::clicked, this, [this] { prepare_assignment(); });
        connect(create_task, &QPushButton::clicked, this, [this] { create_service_task(); });
        connect(claim_task, &QPushButton::clicked, this, [this] { prompt_claim_task(); });
        task_actions_->addWidget(assign_task);
        task_actions_->addWidget(create_task);
        task_actions_->addWidget(claim_task);
        task_actions_->addStretch();
        layout->addLayout(task_actions_);
        layout->addWidget(task_state_);
        layout->addWidget(scroll_area, 1);
        return page;
    }

    void set_task_state(const QString& message, bool is_error) {
        task_state_->setTextFormat(Qt::PlainText);
        task_state_->setText(message);
        task_state_->setStyleSheet(is_error ? "color: #a12828;" : QString());
    }

    void set_service_status(const QString& message) {
        service_status_->setText(message);
    }

    QUrl task_service_endpoint() {
        const auto endpoint = device_service_url(endpoint_input_->text());
        if (endpoint.isEmpty()) {
            set_task_state("请输入有效的协调服务地址。远程服务需要 HTTPS。", true);
        } else if (!token_input_->text().trimmed().isEmpty() && endpoint != owner_credential_endpoint_) {
            set_task_state("服务地址已更改，请重新输入该服务的密钥。", true);
            return {};
        }
        return endpoint;
    }

    bool valid_task_write_settings(QUrl* endpoint) {
        *endpoint = task_service_endpoint();
        if (endpoint->isEmpty()) return false;
        if (task_actor_input_->text().trimmed().isEmpty()) {
            set_task_state("请填写任务操作者 ID。服务端会将它记录为创建者或负责人。", true);
            task_actor_input_->setFocus();
            return false;
        }
        if (token_input_->text().trimmed().isEmpty()) {
            set_task_state("创建和认领任务需要服务端写密钥。", true);
            token_input_->setFocus();
            return false;
        }
        QSettings settings;
        settings.setValue("coordination/endpoint", endpoint_input_->text().trimmed());
        settings.setValue("coordination/taskActor", task_actor_input_->text().trimmed());
        return true;
    }

    void send_task_write(
        const QString& path,
        const QJsonObject& body,
        const QString& success_message,
        const QString& pending_request_key = {},
        bool product_assignment = false) {
        const bool from_customer = path == "/team/requests/assign";
        const auto report = [this, from_customer](const QString& message, bool error) {
            if (from_customer) customer_page_->set_status(message, error);
            else set_task_state(message, error);
        };
        if (active_task_write_request_ != nullptr) {
            report("上一项任务操作仍在进行，请稍后再试。", true);
            return;
        }
        const auto endpoint = task_service_endpoint();
        if (endpoint.isEmpty()) return;
        const auto token = token_input_->text().trimmed().toUtf8();
        const auto request = task_request(endpoint, path, token);
        report("正在提交任务操作…", false);
        auto* reply = network_->post(request, QJsonDocument(body).toJson(QJsonDocument::Compact));
        active_task_write_request_ = reply;
        connect(reply, &QNetworkReply::finished, this,
                [this, reply, endpoint, token, success_message, pending_request_key, product_assignment,
                 from_customer, report] {
            if (active_task_write_request_ != reply) {
                reply->deleteLater();
                return;
            }
            active_task_write_request_ = nullptr;
            const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const auto payload = reply->readAll();
            const auto network_error = reply->error();
            const auto network_message = reply->errorString();
            reply->deleteLater();
            const bool connection_unchanged = endpoint == device_service_url(endpoint_input_->text())
                && token == token_input_->text().trimmed().toUtf8();

            QJsonParseError parse_error;
            const auto document = QJsonDocument::fromJson(payload, &parse_error);
            if (network_error != QNetworkReply::NoError || status < 200 || status >= 300
                || parse_error.error != QJsonParseError::NoError || !document.isObject()) {
                QString message = QString("任务操作失败（HTTP %1）：%2").arg(status).arg(network_message);
                if (parse_error.error == QJsonParseError::NoError && document.isObject()) {
                    const auto error = document.object().value("error").toObject();
                    const auto service_message = error.value("message").toString();
                    const auto hint = error.value("hint").toString();
                    const auto code = error.value("code").toString();
                    if (!service_message.isEmpty()) {
                        message = code.isEmpty()
                            ? QString("任务操作失败：%1").arg(service_message)
                            : QString("任务操作失败（%1）：%2").arg(code, service_message);
                    }
                    if (!hint.isEmpty()) message += QString("\n%1").arg(hint);
                }
                if (from_customer && status == 409) message += "\n请刷新需求后核对当前状态。";
                if (connection_unchanged) report(message, true);
                return;
            }
            const auto response = document.object();
            if (!response.value("ok").toBool()) {
                const auto error = response.value("error").toObject();
                const auto service_message = error.value("message").toString("协调服务拒绝了任务操作。");
                const auto hint = error.value("hint").toString();
                if (connection_unchanged) {
                    report(hint.isEmpty() ? service_message : service_message + "\n" + hint, true);
                }
                return;
            }
            if (!pending_request_key.isEmpty()) {
                QSettings settings;
                settings.remove(pending_request_key);
            }
            if (!connection_unchanged) return;
            const auto task_id = response.value("assignment").toObject().value("task_id").toString();
            if (from_customer) {
                customer_page_->refresh();
                return;
            }
            load_tasks(product_assignment && !task_id.isEmpty()
                ? QString("%1 任务 ID：%2").arg(success_message, task_id) : success_message);
        });
    }

    void prepare_assignment(const QString& customer_request_id = {}, const QString& customer_message = {},
                            const QString& latest_clarification_id = {}) {
        const auto report = [this, from_customer = !customer_request_id.isEmpty()](const QString& message, bool error) {
            if (from_customer) customer_page_->set_status(message, error);
            else set_task_state(message, error);
        };
        if (active_task_write_request_ != nullptr || assignment_roster_pending_) {
            report("上一项任务操作仍在进行，请稍后再试。", true);
            return;
        }
        const auto endpoint = task_service_endpoint();
        if (endpoint.isEmpty()) return;
        const auto owner_token = token_input_->text().trimmed().toUtf8();
        if (owner_token.isEmpty()) {
            report("派发任务需要拥有者写密钥。", true);
            token_input_->setFocus();
            return;
        }
        const auto request = task_request(endpoint, "/team/agents", owner_token);
        assignment_roster_pending_ = true;
        report("正在读取可派发成员…", false);
        auto* reply = network_->get(request);
        connect(reply, &QNetworkReply::finished, this,
                [this, reply, endpoint, owner_token, customer_request_id, customer_message,
                 latest_clarification_id, report] {
            assignment_roster_pending_ = false;
            const auto result = read_device_reply(reply);
            if (endpoint != device_service_url(endpoint_input_->text())
                || endpoint != owner_credential_endpoint_ || owner_token != token_input_->text().trimmed().toUtf8()) return;
            if (!result.error.isEmpty()) {
                report("无法读取团队名册。\n" + result.error, true);
                return;
            }
            const auto choices = assignment_members(result.body);
            if (choices.isEmpty()) {
                report("没有绑定到已配对设备的团队成员。", true);
                return;
            }
            report({}, false);
            create_service_task(choices, customer_request_id, customer_message, latest_clarification_id);
        });
    }

    void create_service_task(const QList<QPair<QString, QString>>& members = {},
                             const QString& customer_request_id = {}, const QString& customer_message = {},
                             const QString& latest_clarification_id = {}) {
        const bool from_customer = !customer_request_id.isEmpty();
        const auto report = [this, from_customer](const QString& message, bool error) {
            if (from_customer) customer_page_->set_status(message, error);
            else set_task_state(message, error);
        };
        if (active_task_write_request_ != nullptr) {
            report("上一项任务操作仍在进行，请稍后再试。", true);
            return;
        }
        const bool is_assignment = !members.isEmpty();
        QUrl endpoint;
        if (is_assignment) {
            endpoint = task_service_endpoint();
            if (endpoint.isEmpty()) return;
        } else if (!valid_task_write_settings(&endpoint)) return;

        QDialog dialog(this);
        dialog.setWindowTitle(is_assignment ? "派发任务" : "新建任务");
        dialog.resize(520, 440);
        auto* layout = new QVBoxLayout(&dialog);
        auto* title = new QLineEdit(&dialog);
        title->setAccessibleName("任务标题");
        title->setPlaceholderText("任务标题（必填，最多 200 字）");
        auto* brief = new QTextEdit(&dialog);
        brief->setAccessibleName("任务说明");
        brief->setPlaceholderText("背景与执行要求（最多 4000 字）");
        if (from_customer) brief->setPlainText(customer_message);
        auto* acceptance = new QTextEdit(&dialog);
        acceptance->setAccessibleName("验收标准");
        acceptance->setPlaceholderText("验收标准（最多 4000 字）");
        auto* buttons = new QHBoxLayout();
        auto* cancel = new QPushButton("取消", &dialog);
        auto* submit = new QPushButton(is_assignment ? "派发" : "创建", &dialog);
        buttons->addStretch();
        buttons->addWidget(cancel);
        buttons->addWidget(submit);
        layout->addWidget(new QLabel("标题", &dialog));
        layout->addWidget(title);
        layout->addWidget(new QLabel("说明", &dialog));
        layout->addWidget(brief, 1);
        layout->addWidget(new QLabel("验收", &dialog));
        layout->addWidget(acceptance, 1);
        QComboBox* member = nullptr;
        QComboBox* runtime = nullptr;
        QTextEdit* memory_documents = nullptr;
        if (is_assignment) {
            member = new QComboBox(&dialog);
            member->setAccessibleName("执行成员");
            for (const auto& entry : members) member->addItem(entry.second, entry.first);
            runtime = new QComboBox(&dialog);
            runtime->setAccessibleName("执行方式");
            runtime->addItem("Codex", "codex");
            runtime->addItem("OpenCode", "opencode");
            runtime->addItem("手动", "manual");
            auto* options = new QFormLayout();
            options->addRow("执行成员", member);
            options->addRow("执行方式", runtime);
            layout->addLayout(options);

            memory_documents = new QTextEdit(&dialog);
            memory_documents->setAccessibleName("OpenViking 文档 URI");
            memory_documents->setAcceptRichText(false);
            memory_documents->setPlaceholderText("可选，每行一个项目文档 URI，最多 8 个");
            memory_documents->setFixedHeight(74);
            layout->addWidget(new QLabel("授权 OpenViking 文档", &dialog));
            layout->addWidget(memory_documents);
        }
        auto* validation = new QLabel(&dialog);
        validation->setTextFormat(Qt::PlainText);
        validation->setWordWrap(true);
        validation->setStyleSheet("color: #a12828;");
        validation->hide();
        layout->addWidget(validation);
        layout->addLayout(buttons);
        QJsonArray memory_refs;
        connect(cancel, &QPushButton::clicked, &dialog, &QDialog::reject);
        connect(submit, &QPushButton::clicked, &dialog, [&] {
            const auto task_title = title->text().trimmed();
            if (task_title.isEmpty() || task_title.size() > 200
                || brief->toPlainText().trimmed().size() > 4000 || acceptance->toPlainText().trimmed().size() > 4000) {
                validation->setText("标题不能为空且最多 200 字，说明和验收最多 4000 字。");
                validation->show();
                return;
            }
            QStringList documents;
            if (memory_documents) {
                static const QRegularExpression document_uri(
                    R"(\Aviking://resources/projects/agents-pc-team/(?:[\p{L}\p{M}\p{N} _()-][\p{L}\p{M}\p{N} _().-]*/)*[\p{L}\p{M}\p{N} _()-][\p{L}\p{M}\p{N} _().-]*\.(?:md|txt)\z)");
                for (const auto& line : memory_documents->toPlainText().split('\n')) {
                    const auto uri = line.trimmed();
                    if (uri.isEmpty()) continue;
                    if (uri.size() > 512 || !document_uri.match(uri).hasMatch()) {
                        validation->setText("请填写项目目录下的完整 OpenViking 文档 URI，文档需为 .md 或 .txt。");
                        validation->show();
                        memory_documents->setFocus();
                        return;
                    }
                    if (!documents.contains(uri)) documents.append(uri);
                }
                if (documents.size() > 8) {
                    validation->setText("每项任务最多授权 8 份 OpenViking 文档。");
                    validation->show();
                    memory_documents->setFocus();
                    return;
                }
            }
            documents.sort();
            memory_refs = QJsonArray::fromStringList(documents);
            dialog.accept();
        });
        if (dialog.exec() != QDialog::Accepted) return;

        const auto title_text = title->text().trimmed();
        const auto brief_text = brief->toPlainText().trimmed();
        const auto acceptance_text = acceptance->toPlainText().trimmed();
        QJsonObject body;
        body.insert("title", title_text);
        if (!brief_text.isEmpty()) body.insert("brief", brief_text);
        if (!acceptance_text.isEmpty()) body.insert("acceptance", acceptance_text);
        const auto route = from_customer ? QString("/team/requests/assign")
            : is_assignment ? QString("/team/tasks/assign") : QString("/task/create");
        if (from_customer) {
            body.insert("customer_request_id", customer_request_id);
            body.insert("expected_clarification_id", latest_clarification_id.isEmpty() ? QJsonValue(QJsonValue::Null)
                                                                                      : QJsonValue(latest_clarification_id));
        }
        if (is_assignment) {
            body.insert("agent_id", member->currentData().toString());
            body.insert("runtime", runtime->currentData().toString());
            if (!memory_refs.isEmpty()) body.insert("memory_refs", memory_refs);
        } else {
            body.insert("actor", task_actor_input_->text().trimmed());
        }
        QJsonObject fingerprint_input = body;
        fingerprint_input.insert("service", is_assignment ? endpoint.toString() : endpoint_input_->text().trimmed());
        if (is_assignment) fingerprint_input.insert("route", route);
        const auto fingerprint = QCryptographicHash::hash(
            QJsonDocument(fingerprint_input).toJson(QJsonDocument::Compact),
            QCryptographicHash::Sha256).toHex();
        QSettings settings;
        const QString pending_request_key =
            QString("coordination/pendingTaskCreate/%1").arg(QString::fromLatin1(fingerprint));
        QString request_id = settings.value(pending_request_key).toString();
        if (request_id.isEmpty()) {
            request_id = QUuid::createUuid().toString(QUuid::WithoutBraces);
            settings.setValue(pending_request_key, request_id);
            settings.sync();
            if (settings.status() != QSettings::NoError) {
                report("无法保存本次创建请求编号，已取消提交以避免重试时创建重复任务。", true);
                return;
            }
        }
        body.insert(is_assignment ? "request_id" : "requestId", request_id);
        send_task_write(route, body, is_assignment ? "任务已派发。" : "任务已创建。", pending_request_key, is_assignment);
    }

    void prompt_claim_task() {
        if (active_task_write_request_ != nullptr) {
            set_task_state("上一项任务操作仍在进行，请稍后再试。", true);
            return;
        }
        QUrl endpoint;
        if (!valid_task_write_settings(&endpoint)) return;
        bool accepted = false;
        const auto task_id = QInputDialog::getText(
            this, "认领任务", "任务 ID", QLineEdit::Normal, {}, &accepted).trimmed();
        if (!accepted) return;
        if (task_id.isEmpty()) {
            set_task_state("请输入任务 ID。", true);
            return;
        }
        QJsonObject body;
        body.insert("taskId", task_id);
        body.insert("actor", task_actor_input_->text().trimmed());
        send_task_write("/task/claim", body, QString("已认领任务 %1。").arg(task_id));
    }

    void clear_task_cards() {
        while (auto* item = task_cards_layout_->takeAt(0)) {
            if (auto* widget = item->widget()) widget->deleteLater();
            delete item;
        }
    }

    void load_tasks(const QString& success_message = {}) {
        auto* previous_request = active_task_request_;
        active_task_request_ = nullptr;
        if (previous_request) previous_request->abort();

        const auto endpoint = task_service_endpoint();
        if (endpoint.isEmpty()) {
            clear_task_cards();
            set_service_status("请检查连接设置");
            return;
        }
        QSettings settings;
        settings.setValue("coordination/endpoint", endpoint_input_->text().trimmed());
        QUrlQuery query;
        query.addQueryItem("limit", "100");
        const auto token = token_input_->text().trimmed().toUtf8();
        auto request = task_request(endpoint, "/task/list", token);
        auto url = request.url();
        url.setQuery(query);
        request.setUrl(url);
        clear_task_cards();
        set_task_state("正在读取任务…", false);
        auto* reply = network_->get(request);
        active_task_request_ = reply;
        connect(reply, &QNetworkReply::finished, this, [this, reply, endpoint, token, success_message] {
            if (active_task_request_ != reply) {
                reply->deleteLater();
                return;
            }
            active_task_request_ = nullptr;
            const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const auto payload = reply->readAll();
            const auto network_error = reply->error();
            const auto network_message = reply->errorString();
            reply->deleteLater();
            if (endpoint != device_service_url(endpoint_input_->text())
                || token != token_input_->text().trimmed().toUtf8()) return;

            QJsonParseError parse_error;
            const auto document = QJsonDocument::fromJson(payload, &parse_error);
            if (network_error != QNetworkReply::NoError || status < 200 || status >= 300) {
                set_service_status(status == 401 ? "服务拒绝访问" : "任务服务不可用");
                set_task_state(QString("任务读取失败（HTTP %1）：%2")
                    .arg(status)
                    .arg(network_message), true);
                return;
            }
            if (parse_error.error != QJsonParseError::NoError || !document.isObject()) {
                set_service_status("服务响应无效");
                set_task_state("任务服务返回的数据格式无效。", true);
                return;
            }
            const auto response = document.object();
            const auto tasks = response.value("tasks").toArray();
            if (!response.value("ok").toBool() || !response.value("tasks").isArray()) {
                set_service_status("服务响应无效");
                set_task_state("任务服务响应缺少有效的 tasks 列表。", true);
                return;
            }
            set_service_status("任务服务已连接");
            clear_task_cards();
            for (const auto& value : tasks) {
                if (value.isObject()) task_cards_layout_->addWidget(make_service_task_card(value.toObject()));
            }
            if (!success_message.isEmpty()) {
                set_task_state(success_message, false);
            } else if (task_cards_layout_->count() == 0) {
                set_task_state("服务已连接，目前没有任务。", false);
            } else {
                set_task_state(QString("已从协调服务读取 %1 条任务。")
                    .arg(task_cards_layout_->count()), false);
            }
        });
    }

    QWidget* make_service_task_card(const QJsonObject& task) {
        auto* card = new QFrame(this);
        card->setObjectName("taskCard");
        auto* layout = new QVBoxLayout(card);
        layout->setContentsMargins(16, 12, 16, 12);
        layout->setSpacing(5);

        const auto task_id = task.value("task_id").toString("未知任务");
        const auto title_text = task.value("title").toString(task_id);
        auto* title = new QLabel(title_text, card);
        title->setTextFormat(Qt::PlainText);
        title->setObjectName("cardTitle");
        auto* brief = new QLabel(task.value("brief").toString(), card);
        brief->setTextFormat(Qt::PlainText);
        brief->setWordWrap(true);
        const auto owner = task.value("owner_session").toString(
            task.value("lease_owner").toString(task.value("created_by").toString("未记录")));
        const auto status = lifecycle_text(task.value("lifecycle").toString());
        const auto revision = task.value("revision").toVariant().toLongLong() != 0
            ? task.value("revision").toVariant().toLongLong()
            : task.value("version").toVariant().toLongLong();
        const auto stale = task.value("stale").toInt() != 0;
        auto* metadata = new QLabel(
            QString("负责人：%1 · 状态：%2 · 修订：%3%4")
                .arg(owner, status)
                .arg(QString::number(revision))
                .arg(stale ? " · 租约已失效" : ""), card);
        metadata->setObjectName("muted");
        layout->addWidget(title);
        if (!brief->text().isEmpty()) layout->addWidget(brief);
        layout->addWidget(metadata);

        const auto blockers = task.value("blockedBy").toArray();
        if (!blockers.isEmpty()) {
            QStringList blocker_ids;
            for (const auto& blocker : blockers) blocker_ids.push_back(blocker.toString());
            auto* dependencies = new QLabel(QString("依赖任务：%1").arg(blocker_ids.join("、")), card);
            dependencies->setObjectName("muted");
            layout->addWidget(dependencies);
        }

        auto* details = new QPushButton("查看验收与证据", card);
        connect(details, &QPushButton::clicked, this,
                [this, task_id] { show_task_details(task_id); });
        layout->addWidget(details, 0, Qt::AlignLeft);
        return card;
    }

    void prepare_reassignment(QWidget* panel, QLabel* status, const QUrl& endpoint,
                              const QByteArray& owner_token, const QString& task_id, const QString& current_agent) {
        const auto connection_matches = [this, endpoint, owner_token] {
            return endpoint == device_service_url(endpoint_input_->text()) && endpoint == owner_credential_endpoint_
                && owner_token == token_input_->text().trimmed().toUtf8();
        };
        if (!connection_matches()) {
            status->setText("请检查拥有者密钥，再重新打开任务详情。");
            return;
        }

        panel->setEnabled(false);
        status->setText("正在读取可转派成员…");
        auto* roster_reply = network_->get(task_request(endpoint, "/team/agents", owner_token));
        connect(roster_reply, &QNetworkReply::finished, panel,
                [this, roster_reply, panel, status, endpoint, owner_token, task_id, current_agent,
                 connection_matches] {
            const auto result = read_device_reply(roster_reply);
            panel->setEnabled(true);
            if (!connection_matches()) {
                status->setText("协调服务连接已更改，请重新打开任务详情。");
                return;
            }
            if (!result.error.isEmpty()) {
                status->setText("无法读取团队名册：" + result.error);
                return;
            }
            const auto members = assignment_members(result.body, current_agent);
            if (members.isEmpty()) {
                status->setText("没有可接手此任务的其他已配对成员。");
                return;
            }

            status->clear();
            QPointer<QWidget> panel_guard(panel);
            QDialog dialog(panel->window());
            dialog.setWindowTitle("转派任务");
            auto* layout = new QFormLayout(&dialog);
            auto* member = new QComboBox(&dialog);
            member->setAccessibleName("接手成员");
            for (const auto& entry : members) member->addItem(entry.second, entry.first);
            layout->addRow("接手成员", member);
            auto* cancel = new QPushButton("取消", &dialog);
            auto* submit = new QPushButton("确认转派", &dialog);
            layout->addRow(cancel, submit);
            connect(cancel, &QPushButton::clicked, &dialog, &QDialog::reject);
            connect(submit, &QPushButton::clicked, &dialog, &QDialog::accept);
            if (dialog.exec() != QDialog::Accepted || !panel_guard) return;
            if (!connection_matches()) {
                status->setText("协调服务连接已更改，请重新打开任务详情。");
                return;
            }

            const auto agent_id = member->currentData().toString();
            const QJsonObject body{{"task_id", task_id}, {"agent_id", agent_id}};
            panel->setEnabled(false);
            status->setText("正在转派任务…");
            auto* reply = network_->post(task_request(endpoint, "/team/tasks/reassign", owner_token),
                QJsonDocument(body).toJson(QJsonDocument::Compact));
            connect(reply, &QNetworkReply::finished, this,
                    [this, reply, panel_guard, status, endpoint, owner_token, task_id, agent_id,
                     connection_matches] {
                const auto result = read_device_reply(reply);
                const auto assignment = result.body.value("assignment").toObject();
                QString error;
                if (!result.error.isEmpty()) {
                    error = "转派失败：" + result.error;
                } else if (assignment.value("task_id").toString() != task_id
                           || assignment.value("agent_id").toString() != agent_id) {
                    error = "无法确认转派结果，请重新打开任务详情核对。";
                }
                if (!panel_guard) {
                    if (connection_matches()) {
                        if (error.isEmpty()) load_tasks("任务已转派。");
                        else set_task_state(error, true);
                    }
                    return;
                }
                if (!error.isEmpty()) {
                    status->setText(error);
                    panel_guard->setEnabled(true);
                    return;
                }
                status->setText("任务已转派。");
                if (connection_matches()) {
                    load_assignment_details(panel_guard, endpoint, owner_token, task_id);
                    load_tasks("任务已转派。");
                } else {
                    panel_guard->setEnabled(true);
                }
            });
        });
        connect(panel, &QObject::destroyed, roster_reply, &QObject::deleteLater);
    }

    void load_assignment_details(QWidget* panel, const QUrl& endpoint, const QByteArray& token, const QString& task_id) {
        panel->setEnabled(false);
        auto request = task_request(endpoint, "/team/tasks/detail", token);
        auto url = request.url();
        QUrlQuery query;
        query.addQueryItem("task_id", task_id);
        url.setQuery(query);
        request.setUrl(url);
        auto* reply = network_->get(request);
        connect(reply, &QNetworkReply::finished, panel, [this, reply, panel, endpoint, token, task_id] {
            const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const auto result = read_device_reply(reply);
            panel->setEnabled(true);
            if (status == 404 && panel->layout() == nullptr) return;
            if (auto* old_layout = panel->layout()) {
                while (auto* item = old_layout->takeAt(0)) {
                    delete item->widget();
                    delete item;
                }
                delete old_layout;
            }
            auto* layout = new QVBoxLayout(panel);
            layout->setContentsMargins(0, 0, 0, 0);
            panel->show();
            auto* heading = new QLabel("设备派发与验收", panel);
            heading->setObjectName("cardTitle");
            layout->addWidget(heading);
            auto* refresh = new QPushButton("刷新设备执行状态", panel);
            layout->addWidget(refresh, 0, Qt::AlignLeft);
            connect(refresh, &QPushButton::clicked, panel, [this, panel, refresh, endpoint, token, task_id] {
                if (endpoint != device_service_url(endpoint_input_->text()) || endpoint != owner_credential_endpoint_
                    || token != token_input_->text().trimmed().toUtf8()) {
                    refresh->setText("协调服务连接已更改，请重新打开任务详情");
                    refresh->setEnabled(false);
                    return;
                }
                refresh->setText("正在刷新设备执行状态…");
                load_assignment_details(panel, endpoint, token, task_id);
            });
            const auto add_line = [panel, layout](const QString& value) {
                auto* row = new QLabel(value, panel);
                row->setTextFormat(Qt::PlainText);
                row->setWordWrap(true);
                row->setTextInteractionFlags(Qt::TextSelectableByMouse);
                layout->addWidget(row);
                return row;
            };
            const auto assignment = result.body.value("assignment").toObject();
            if (!result.error.isEmpty() || assignment.value("task_id").toString() != task_id) {
                add_line("设备派发信息读取失败。" + result.error);
                return;
            }
            const auto state = assignment.value("state").toString();
            const auto parent_task = assignment.value("parent_task_id").toString();
            add_line(QString("%1 · %2\n执行成员：%3\n执行设备：%4").arg(
                state == "review" && !parent_task.isEmpty() ? "等待创建成员验收" : assignment_state_text(state),
                assignment.value("runtime").toString(),
                assignment.value("agent_id").toString(), assignment.value("device_id").toString()));
            if (!parent_task.isEmpty()) {
                add_line(QString("上级任务：%1\n创建成员：%2")
                    .arg(parent_task, assignment.value("parent_agent_id").toString()));
            }
            const auto review_note = assignment.value("review_note").toString();
            if (!review_note.isEmpty()) add_line("验收备注：" + review_note);
            QStringList memory_documents;
            for (const auto& uri : assignment.value("memory_refs").toArray()) {
                if (uri.isString()) memory_documents.append(uri.toString());
            }
            if (!memory_documents.isEmpty()) {
                add_line("已授权的 OpenViking 文档\n" + memory_documents.join('\n'));
            }

            const auto lifecycle = assignment.value("task").toObject().value("lifecycle").toString();
            if ((state == "assigned" || state == "running") && lifecycle != "done" && lifecycle != "canceled"
                && parent_task.isEmpty()) {
                auto* move = new QPushButton("转派给其他成员…", panel);
                layout->addWidget(move, 0, Qt::AlignLeft);
                auto* move_status = add_line("原执行设备有有效租约时，任务需等到租约到期才能转派。");
                const auto agent_id = assignment.value("agent_id").toString();
                connect(move, &QPushButton::clicked, panel, [this, panel, move_status, endpoint, token, task_id, agent_id] {
                    prepare_reassignment(panel, move_status, endpoint, token, task_id, agent_id);
                });
            }

            const auto evidence = result.body.value("evidence").toObject();
            const auto evidence_id = evidence.value("evidence_id").toInteger();
            if (evidence_id <= 0) return;
            const bool admissible = evidence.value("admissible").toInt() != 0;
            const auto outcome = evidence.value("outcome").toString();
            const auto outcome_label = outcome == "pass" ? QString("通过")
                : outcome == "fail" ? QString("失败") : QString("未确定");
            add_line(QString("证据 #%1 · 执行结果：%2 · %3").arg(evidence_id).arg(
                outcome_label, admissible ? "可采信" : "不可采信"));
            const auto body = evidence.value("content").toString();
            if (!body.isEmpty()) {
                auto* content = new QTextEdit(panel);
                content->setAccessibleName("执行结果正文");
                content->setReadOnly(true);
                content->setPlainText(body);
                content->setMinimumHeight(160);
                layout->addWidget(content);
            } else {
                add_line("执行结果正文不可用。");
            }
            if (state != "review" || !parent_task.isEmpty()) return;

            auto* note = new QLineEdit(panel);
            note->setAccessibleName("验收备注");
            note->setPlaceholderText("验收备注（可选）");
            note->setMaxLength(2000);
            layout->addWidget(note);
            auto* status_label = add_line({});
            auto* actions = new QHBoxLayout();
            auto* accept = new QPushButton("通过验收", panel);
            auto* return_task = new QPushButton("退回任务", panel);
            actions->addWidget(accept);
            actions->addWidget(return_task);
            actions->addStretch();
            layout->addLayout(actions);
            const bool can_accept = admissible && outcome == "pass" && !body.isEmpty();
            accept->setEnabled(can_accept);
            const auto review = [this, panel, endpoint, token, task_id, evidence_id, note, status_label]
                                (const QString& decision) {
                if (endpoint != device_service_url(endpoint_input_->text())
                    || token != token_input_->text().trimmed().toUtf8()) {
                    status_label->setText("协调服务连接已更改，请从任务页重新打开详情。");
                    return;
                }
                QJsonObject body{{"task_id", task_id}, {"evidence_id", evidence_id}, {"decision", decision}};
                if (!note->text().trimmed().isEmpty()) body.insert("note", note->text().trimmed());
                panel->setEnabled(false);
                status_label->setText("正在提交验收决定…");
                auto* reply = network_->post(task_request(endpoint, "/team/tasks/review", token),
                    QJsonDocument(body).toJson(QJsonDocument::Compact));
                const auto success_message = decision == "accept" ? QString("任务已通过验收。") : QString("任务已退回。");
                connect(reply, &QNetworkReply::finished, this, [this, reply, panel_guard = QPointer{panel},
                        endpoint, token, task_id, status_label, success_message] {
                    const auto result = read_device_reply(reply);
                    const bool connection_matches = endpoint == device_service_url(endpoint_input_->text())
                        && token == token_input_->text().trimmed().toUtf8();
                    if (!panel_guard) {
                        if (connection_matches) {
                            if (result.error.isEmpty()) load_tasks(success_message);
                            else set_task_state("验收提交失败：" + result.error, true);
                        }
                        return;
                    }
                    if (!result.error.isEmpty()) {
                        status_label->setText("验收提交失败：" + result.error);
                        panel_guard->setEnabled(true);
                        return;
                    }
                    load_assignment_details(panel_guard, endpoint, token, task_id);
                    if (connection_matches) load_tasks();
                });
            };
            connect(accept, &QPushButton::clicked, panel, [review] { review("accept"); });
            connect(return_task, &QPushButton::clicked, panel, [review] { review("return"); });
        });
        connect(panel, &QObject::destroyed, reply, &QObject::deleteLater);
    }

    void show_task_details(const QString& task_id) {
        const auto endpoint = task_service_endpoint();
        if (endpoint.isEmpty()) return;
        const auto token = token_input_->text().trimmed().toUtf8();

        auto* dialog = new QDialog(this);
        dialog->setAttribute(Qt::WA_DeleteOnClose);
        dialog->setWindowTitle("任务详情");
        dialog->resize(760, 620);
        auto* dialog_layout = new QVBoxLayout(dialog);
        auto* heading = new QLabel("正在读取任务详情…", dialog);
        heading->setObjectName("pageTitle");
        dialog_layout->addWidget(heading);

        auto* content = new QWidget(dialog);
        auto* content_layout = new QVBoxLayout(content);
        content_layout->setContentsMargins(0, 0, 0, 0);
        content_layout->setSpacing(10);
        auto* scroll = new QScrollArea(dialog);
        scroll->setWidgetResizable(true);
        scroll->setFrameShape(QFrame::NoFrame);
        scroll->setWidget(content);
        dialog_layout->addWidget(scroll, 1);
        auto* close = new QPushButton("关闭", dialog);
        connect(close, &QPushButton::clicked, dialog, &QDialog::accept);
        dialog_layout->addWidget(close, 0, Qt::AlignRight);
        dialog->show();

        QUrlQuery query;
        query.addQueryItem("taskId", task_id);
        auto request = task_request(endpoint, "/task/get", token);
        auto url = request.url();
        url.setQuery(query);
        request.setUrl(url);

        auto* reply = network_->get(request);
        QPointer<QDialog> dialog_guard(dialog);
        connect(reply, &QNetworkReply::finished, this,
                [this, reply, dialog_guard, task_id, endpoint, token] {
            const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const auto payload = reply->readAll();
            const auto network_error = reply->error();
            const auto network_message = reply->errorString();
            reply->deleteLater();
            if (!dialog_guard) return;

            QJsonParseError parse_error;
            const auto document = QJsonDocument::fromJson(payload, &parse_error);
            if (network_error != QNetworkReply::NoError || status < 200 || status >= 300
                || parse_error.error != QJsonParseError::NoError || !document.isObject()) {
                dialog_guard->findChild<QLabel*>()->setText("任务详情读取失败");
                auto* message = new QLabel(
                    QString("HTTP %1 · %2").arg(status).arg(network_message), dialog_guard);
                message->setWordWrap(true);
                dialog_guard->findChild<QVBoxLayout*>()->addWidget(message);
                return;
            }

            const auto response = document.object();
            const auto task = response.value("task").toObject();
            if (!response.value("ok").toBool() || task.value("task_id").toString() != task_id) {
                dialog_guard->findChild<QLabel*>()->setText("服务端未返回请求的任务。");
                return;
            }

            auto* heading_label = dialog_guard->findChild<QLabel*>();
            heading_label->setTextFormat(Qt::PlainText);
            heading_label->setText(task.value("title").toString(task_id));
            auto* details_layout = qobject_cast<QVBoxLayout*>(
                dialog_guard->findChild<QScrollArea*>()->widget()->layout());
            const auto add_detail = [dialog_guard, details_layout](const QString& label, const QString& value) {
                auto* row = new QLabel(QString("%1\n%2").arg(label, value), dialog_guard);
                row->setTextFormat(Qt::PlainText);
                row->setWordWrap(true);
                row->setTextInteractionFlags(Qt::TextSelectableByMouse);
                details_layout->addWidget(row);
            };
            add_detail("任务 ID", task.value("task_id").toString());
            add_detail("状态", lifecycle_text(task.value("lifecycle").toString()));
            add_detail("负责人会话", task.value("lease_owner").toString(
                task.value("owner_session").toString("未记录")));
            const auto lease_until = task.value("lease_until").toDouble();
            const auto lease_text = lease_until > 0
                ? QDateTime::fromMSecsSinceEpoch(static_cast<qint64>(lease_until))
                    .toLocalTime().toString("yyyy-MM-dd HH:mm:ss")
                : QString("无有效租约");
            add_detail("租约", QString("%1 · %2")
                .arg(lease_text, task.value("stale").toInt() != 0 ? "已失效" : "当前状态未标记失效"));
            add_detail("任务说明", task.value("brief").toString().isEmpty()
                ? "未填写" : task.value("brief").toString());
            add_detail("验收标准", task.value("acceptance").toString().isEmpty()
                ? "未填写" : task.value("acceptance").toString());
            add_detail("依赖与执行条件", task.value("ready").toBool()
                ? "当前就绪" : "当前未就绪，请检查任务依赖与执行条件");
            const auto warnings = task.value("writeScopeWarnings").toArray();
            if (!warnings.isEmpty()) {
                QStringList warning_text;
                for (const auto& warning : warnings) warning_text.push_back(warning.toString());
                add_detail("写入范围提示", warning_text.join("\n"));
            }
            if (!token.isEmpty()) {
                auto* product_details = new QWidget(dialog_guard);
                product_details->setVisible(false);
                details_layout->addWidget(product_details);
                load_assignment_details(product_details, endpoint, token, task_id);
            }
            auto* evidence_heading = new QLabel("证据历史", dialog_guard);
            evidence_heading->setObjectName("cardTitle");
            details_layout->addWidget(evidence_heading);

            QUrlQuery evidence_query;
            evidence_query.addQueryItem("taskId", task_id);
            auto evidence_request = task_request(endpoint, "/task/evidence", token);
            auto evidence_url = evidence_request.url();
            evidence_url.setQuery(evidence_query);
            evidence_request.setUrl(evidence_url);
            auto* evidence_reply = network_->get(evidence_request);
            connect(evidence_reply, &QNetworkReply::finished, this,
                    [evidence_reply, dialog_guard] {
                const auto status = evidence_reply->attribute(
                    QNetworkRequest::HttpStatusCodeAttribute).toInt();
                const auto payload = evidence_reply->readAll();
                const auto network_error = evidence_reply->error();
                const auto network_message = evidence_reply->errorString();
                evidence_reply->deleteLater();
                if (!dialog_guard) return;

                auto* details_layout = qobject_cast<QVBoxLayout*>(
                    dialog_guard->findChild<QScrollArea*>()->widget()->layout());
                QJsonParseError parse_error;
                const auto document = QJsonDocument::fromJson(payload, &parse_error);
                if (network_error != QNetworkReply::NoError || status < 200 || status >= 300
                    || parse_error.error != QJsonParseError::NoError || !document.isObject()
                    || !document.object().value("evidence").isArray()) {
                    auto* message = new QLabel(
                        QString("证据读取失败（HTTP %1）：%2").arg(status).arg(network_message),
                        dialog_guard);
                    message->setWordWrap(true);
                    details_layout->addWidget(message);
                    return;
                }

                const auto evidence = document.object().value("evidence").toArray();
                if (evidence.isEmpty()) {
                    details_layout->addWidget(new QLabel("尚无证据记录。", dialog_guard));
                    return;
                }
                for (const auto& value : evidence) {
                    if (!value.isObject()) continue;
                    const auto item = value.toObject();
                    QStringList lines;
                    lines.push_back(QString("#%1 · %2 · %3")
                        .arg(item.value("evidence_id").toVariant().toLongLong())
                        .arg(item.value("outcome").toString("unknown"))
                        .arg(item.value("admissible").toInt() != 0 ? "可采信" : "不可采信"));
                    lines.push_back(QString("报告人：%1 · %2")
                        .arg(item.value("actor").toString("未记录"),
                             QDateTime::fromMSecsSinceEpoch(
                                 static_cast<qint64>(item.value("created_at").toDouble()))
                                 .toLocalTime().toString("yyyy-MM-dd HH:mm:ss")));
                    if (!item.value("note").toString().isEmpty()) {
                        lines.push_back("说明：" + item.value("note").toString());
                    }
                    if (!item.value("evidence_ref").toString().isEmpty()) {
                        lines.push_back("引用：" + item.value("evidence_ref").toString());
                    }
                    if (!item.value("ref_sha256").toString().isEmpty()) {
                        lines.push_back("SHA-256：" + item.value("ref_sha256").toString());
                    }
                    if (!item.value("verified_by").toString().isEmpty()) {
                        lines.push_back(QString("复核人：%1 · 验收条目：%2 · 方法：%3")
                            .arg(item.value("verified_by").toString(),
                                 item.value("acceptance_ref").toString("未指定"),
                                 item.value("verification_method").toString("未指定")));
                    }
                    const auto reasons = item.value("reasons");
                    if (reasons.isArray()) {
                        for (const auto& reason : reasons.toArray()) {
                            lines.push_back("判定：" + reason.toString());
                        }
                    } else if (reasons.isString() && !reasons.toString().isEmpty()) {
                        lines.push_back("判定：" + reasons.toString());
                    }
                    auto* card = new QFrame(dialog_guard);
                    card->setObjectName("taskCard");
                    auto* card_layout = new QVBoxLayout(card);
                    auto* text = new QLabel(lines.join("\n"), card);
                    text->setTextFormat(Qt::PlainText);
                    text->setWordWrap(true);
                    text->setTextInteractionFlags(Qt::TextSelectableByMouse);
                    card_layout->addWidget(text);
                    details_layout->addWidget(card);
                }
            });
        });
    }

    QWidget* make_sessions_page() {
        auto* page = new QFrame(this);
        page->setObjectName("page");
        auto* layout = new QVBoxLayout(page);
        layout->setContentsMargins(28, 28, 28, 28);
        layout->setSpacing(12);

        auto* title = new QLabel("本机会话", page);
        title->setObjectName("pageTitle");
        auto* detail = new QLabel(
#ifdef Q_OS_ANDROID
            "可导入 DeepSeek Harness Mobile 的工作区 ZIP 以读取会话索引。账号同步仅发送会话元数据。",
#else
            "读取 OpenCode、WorkBuddy、Codex 和 DeepSeek Harness 的本机会话索引。此页只显示元数据，不读取会话正文。",
#endif
            page);
        detail->setObjectName("muted");
        detail->setWordWrap(true);
        auto* refresh = new QPushButton("重新扫描", page);
        session_refresh_ = refresh;
        connect(refresh, &QPushButton::clicked, this, [this] { load_local_sessions(); });

        auto* identity_heading = new QLabel("账号与设备同步", page);
        identity_heading->setObjectName("cardTitle");
        identity_row_ = new QBoxLayout(QBoxLayout::LeftToRight);
        session_account_input_ = new QLineEdit(page);
        session_account_input_->setPlaceholderText("账号标识");
        session_device_input_ = new QLineEdit(page);
        session_device_input_->setPlaceholderText("设备标识");
        identity_row_->addWidget(session_account_input_);
        identity_row_->addWidget(session_device_input_);
        session_token_input_ = new QLineEdit(page);
        session_token_input_->setPlaceholderText("此设备的凭证");
        session_token_input_->setEchoMode(QLineEdit::Password);
        auto* show_token = new QPushButton("显示凭证", page);
        show_token->setCheckable(true);
        connect(show_token, &QPushButton::toggled, this, [this, show_token](bool visible) {
            session_token_input_->setEchoMode(visible ? QLineEdit::Normal : QLineEdit::Password);
            show_token->setText(visible ? "隐藏凭证" : "显示凭证");
        });
        auto* credential_row = new QHBoxLayout();
        credential_row->addWidget(session_token_input_, 1);
        credential_row->addWidget(show_token);
        auto* identity_detail = new QLabel(
            "可在“团队”页配对设备或在此输入已有凭证。凭证只保留在当前进程内。", page);
        identity_detail->setObjectName("muted");
        identity_detail->setWordWrap(true);
        session_sync_button_ = new QPushButton("扫描并同步索引", page);
        connect(session_sync_button_, &QPushButton::clicked, this,
                [this] { sync_local_session_indexes(); });

        session_state_ = new QLabel("选择此页面后扫描本机会话索引。", page);
        session_state_->setObjectName("muted");
        session_state_->setWordWrap(true);
        session_cards_layout_ = new QVBoxLayout();
        session_cards_layout_->setSpacing(8);
        auto* session_cards = new QWidget(page);
        session_cards->setLayout(session_cards_layout_);
        auto* scroll_area = new QScrollArea(page);
        scroll_area->setWidgetResizable(true);
        scroll_area->setFrameShape(QFrame::NoFrame);
        scroll_area->setWidget(session_cards);

        layout->addWidget(title);
        layout->addWidget(detail);
        layout->addWidget(identity_heading);
        layout->addLayout(identity_row_);
        layout->addLayout(credential_row);
        layout->addWidget(identity_detail);
        layout->addWidget(session_sync_button_, 0, Qt::AlignLeft);
        session_pull_button_ = new QPushButton("更新跨设备索引", page);
        connect(session_pull_button_, &QPushButton::clicked, this,
                [this] { refresh_remote_session_indexes(); });
        layout->addWidget(session_pull_button_, 0, Qt::AlignLeft);
        layout->addWidget(refresh, 0, Qt::AlignLeft);
#ifdef Q_OS_ANDROID
        auto* import_dsh = new QPushButton("导入 DSH Mobile 会话索引…", page);
        connect(import_dsh, &QPushButton::clicked, this, [this, import_dsh] {
            const auto document = QFileDialog::getOpenFileUrl(this, "选择 DSH Mobile 工作区 ZIP");
            if (document.isEmpty()) return;
            import_dsh->setEnabled(false);
            import_dsh->setText("正在导入索引…");
            auto* watcher = new QFutureWatcher<int>(this);
            connect(watcher, &QFutureWatcher<int>::finished, this, [this, import_dsh, watcher] {
                const int count = watcher->result();
                watcher->deleteLater();
                import_dsh->setEnabled(true);
                import_dsh->setText("导入 DSH Mobile 会话索引…");
                if (count < 0) {
                    QMessageBox::warning(this, "导入会话索引",
                        "无法读取此备份。请选择 DSH Mobile 导出的本地工作区 ZIP 文件。");
                    return;
                }
                QMessageBox::information(this, "导入会话索引",
                    count == 0 ? QStringLiteral("此备份未包含可导入的会话。")
                               : QString("已读入 %1 条会话索引。配对后可选择“扫描并同步索引”。").arg(count));
                load_local_sessions();
            });
            watcher->setFuture(QtConcurrent::run([document] { return import_dsh_session_backup(document); }));
        });
        layout->addWidget(import_dsh, 0, Qt::AlignLeft);
#endif
        layout->addWidget(session_state_);
        layout->addWidget(scroll_area, 1);
        return page;
    }

    void load_local_sessions() {
        if (session_scan_running_) return;

        while (auto* item = session_cards_layout_->takeAt(0)) {
            if (auto* widget = item->widget()) widget->deleteLater();
            delete item;
        }
        session_scan_running_ = true;
        session_refresh_->setEnabled(false);
        session_state_->setText("正在扫描本机会话索引…");
        session_state_->setStyleSheet(QString());

        auto* watcher = new QFutureWatcher<LocalSessionReadResult>(this);
        connect(watcher, &QFutureWatcher<LocalSessionReadResult>::finished, this,
                [this, watcher] {
                    const auto result = watcher->result();
                    for (const auto& session : result.sessions) {
                        auto* card = new QFrame(this);
                        card->setObjectName("taskCard");
                        auto* card_layout = new QVBoxLayout(card);
                        card_layout->setContentsMargins(14, 10, 14, 10);
                        card_layout->setSpacing(4);
                        auto* session_id = new QLabel(session.session_id, card);
                        session_id->setObjectName("cardTitle");
                        session_id->setTextInteractionFlags(Qt::TextSelectableByMouse);
                        auto* metadata = new QLabel(
                            QString("%1 · %2 · %3")
                                .arg(session.source, session.status,
                                     QDateTime::fromMSecsSinceEpoch(session.updated_at)
                                         .toLocalTime().toString("yyyy-MM-dd HH:mm")), card);
                        metadata->setObjectName("muted");
                        card_layout->addWidget(session_id);
                        card_layout->addWidget(metadata);
#ifdef Q_OS_WIN
                        const auto resume_id = local_codex_resume_id(session);
                        if (!resume_id.isEmpty()) {
                            auto* open = new QPushButton("在 Codex 中打开…", card);
                            connect(open, &QPushButton::clicked, card, [card, resume_id] {
                                const auto error = start_local_codex_session(resume_id);
                                if (!error.isEmpty()) QMessageBox::warning(card, "打开会话", error);
                            });
                            card_layout->addWidget(open, 0, Qt::AlignLeft);
                        } else if (const auto url = local_desktop_session_url(session); url.isValid()) {
                            const auto source = session.source;
                            auto* open = new QPushButton(QString("在 %1 中打开…").arg(source), card);
                            connect(open, &QPushButton::clicked, card, [card, url, source] {
                                if (!QDesktopServices::openUrl(url)) {
                                    QMessageBox::warning(card, "打开会话",
                                        QString("无法打开 %1 桌面版。请检查安装。").arg(source));
                                }
                            });
                            card_layout->addWidget(open, 0, Qt::AlignLeft);
                        }
#endif
                        session_cards_layout_->addWidget(card);
                    }

                    QStringList status_parts;
                    status_parts.push_back(QString("找到 %1 个本机会话").arg(result.sessions.size()));
                    for (const auto& warning : result.warnings) status_parts.push_back(warning);
                    session_state_->setText(status_parts.join("\n"));
                    session_state_->setStyleSheet(
                        result.warnings.isEmpty() ? QString() : "color: #825b12;");
                    session_scan_running_ = false;
                    session_refresh_->setEnabled(true);
                    watcher->deleteLater();
                });
        watcher->setFuture(QtConcurrent::run([] { return read_local_sessions(); }));
    }

    void refresh_remote_session_indexes() {
        if (active_session_pull_request_ != nullptr || active_session_sync_request_ != nullptr) return;
        const auto account_id = session_account_input_->text().trimmed();
        const auto device_id = session_device_input_->text().trimmed();
        const auto token = session_token_input_->text().trimmed();
        const auto endpoint = device_service_url(endpoint_input_->text());
        if (endpoint.isEmpty()) {
            set_session_sync_state("请填写有效的协调服务地址。远程同步需要 HTTPS。", true);
            return;
        }
        if (account_id.isEmpty() || device_id.isEmpty() || token.isEmpty()) {
            set_session_sync_state("请填写账号标识、设备标识和此设备的 session-index 凭证。", true);
            return;
        }
        if (endpoint != credential_endpoint_) {
            set_session_sync_state("服务地址已更改。请重新输入该服务的设备凭证。", true);
            return;
        }

        QSettings settings;
        settings.setValue("coordination/endpoint", endpoint_input_->text().trimmed());
        settings.setValue("sessionIndex/accountId", account_id);
        settings.setValue("sessionIndex/deviceId", device_id);
        session_sync_button_->setEnabled(false);
        session_pull_button_->setEnabled(false);
        set_session_sync_state("正在读取已缓存的跨设备索引…", false);
        const auto cached = read_cached_session_indexes(session_outbox_path(), account_id);
        if (!cached.ok()) {
            set_session_sync_state(cached.error, true);
            session_sync_button_->setEnabled(true);
            session_pull_button_->setEnabled(true);
            return;
        }
        show_remote_session_indexes(cached.records, cached.cursor, "正在检查服务端索引变更…");
        pull_session_index_page(endpoint, account_id, token.toUtf8(), cached.cursor);
    }

    void show_remote_session_indexes(
        const QVector<RemoteSessionIndexRecord>& records,
        quint64 cursor,
        const QString& state) {
        while (auto* item = session_cards_layout_->takeAt(0)) {
            if (auto* widget = item->widget()) widget->deleteLater();
            delete item;
        }
        for (const auto& record : records) {
            auto* card = new QFrame(this);
            card->setObjectName("taskCard");
            auto* card_layout = new QVBoxLayout(card);
            card_layout->setContentsMargins(14, 10, 14, 10);
            card_layout->setSpacing(4);
            auto* session_id = new QLabel(record.source_session_id, card);
            session_id->setObjectName("cardTitle");
            session_id->setTextInteractionFlags(Qt::TextSelectableByMouse);
            auto* metadata = new QLabel(
                QString("%1 · 设备 %2 · %3")
                    .arg(record.source, record.device_id,
                         QDateTime::fromMSecsSinceEpoch(record.source_updated_at)
                             .toLocalTime().toString("yyyy-MM-dd HH:mm")), card);
            metadata->setObjectName("muted");
            card_layout->addWidget(session_id);
            card_layout->addWidget(metadata);
            session_cards_layout_->addWidget(card);
        }
        session_state_->setStyleSheet(QString());
        if (!state.isEmpty()) {
            session_state_->setText(state);
        } else {
            session_state_->setText(
                QString("已缓存 %1 条同账号跨设备会话索引，游标 %2。")
                    .arg(records.size()).arg(QString::number(cursor)));
        }
    }

    QString session_outbox_path() const {
        return QDir(QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation))
            .filePath("session-index-outbox.sqlite");
    }

    void set_session_sync_state(const QString& message, bool is_error) {
        session_state_->setText(message);
        session_state_->setStyleSheet(is_error ? "color: #a12828;" : QString());
    }

    void sync_local_session_indexes() {
        if (active_session_sync_request_ != nullptr || active_session_pull_request_ != nullptr
            || session_scan_running_) return;
        SessionIndexIdentity identity{
            session_account_input_->text().trimmed(),
            session_device_input_->text().trimmed(),
        };
        const auto endpoint_text = endpoint_input_->text().trimmed();
        const auto endpoint = device_service_url(endpoint_text);
        if (endpoint.isEmpty()) {
            set_session_sync_state("请填写有效的协调服务地址。远程同步需要 HTTPS。", true);
            return;
        }
        const auto token = session_token_input_->text().trimmed().toUtf8();
        if (identity.account_id.isEmpty() || identity.device_id.isEmpty() || token.isEmpty()) {
            set_session_sync_state("请填写账号标识、设备标识和此设备的 session-index 凭证。", true);
            return;
        }
        if (endpoint != credential_endpoint_) {
            set_session_sync_state("服务地址已更改。请重新输入该服务的设备凭证。", true);
            return;
        }

        QSettings settings;
        settings.setValue("coordination/endpoint", endpoint_text);
        settings.setValue("sessionIndex/accountId", identity.account_id);
        settings.setValue("sessionIndex/deviceId", identity.device_id);
        session_sync_button_->setEnabled(false);
        session_pull_button_->setEnabled(false);
        set_session_sync_state("正在扫描本机会话索引…", false);

        auto* watcher = new QFutureWatcher<LocalSessionReadResult>(this);
        connect(watcher, &QFutureWatcher<LocalSessionReadResult>::finished, this,
                [this, watcher, identity, endpoint, token] {
                    const auto scan = watcher->result();
                    watcher->deleteLater();
                    if (!scan.warnings.isEmpty()) {
                        set_session_sync_state(
                            "本机索引未能完整读取。为避免将不完整快照解释为删除，本次未同步。 "
                            + scan.warnings.join(" "), true);
                        session_sync_button_->setEnabled(true);
                        session_pull_button_->setEnabled(true);
                        return;
                    }

                    const auto pending = prepare_session_index_batch(
                        session_outbox_path(), identity, scan.sessions, scan.available_sources);
                    if (!pending.ok()) {
                        set_session_sync_state(pending.error, true);
                        session_sync_button_->setEnabled(true);
                        session_pull_button_->setEnabled(true);
                        return;
                    }
                    if (!pending.batch) {
                        const auto cached = read_cached_session_indexes(
                            session_outbox_path(), identity.account_id);
                        if (!cached.ok()) {
                            set_session_sync_state(cached.error, true);
                            session_sync_button_->setEnabled(true);
                            session_pull_button_->setEnabled(true);
                            return;
                        }
                        session_sync_button_->setEnabled(false);
                        pull_session_index_page(endpoint, identity.account_id, token, cached.cursor);
                        return;
                    }

                    auto request = device_request(endpoint, "/session-index/sync", token);
                    request.setTransferTimeout(15000);
                    set_session_sync_state(
                        QString("正在同步 %1 条索引记录…")
                            .arg(QString::number(pending.batch->sessions.size())), false);
                    auto* reply = network_->post(
                        request, QJsonDocument(pending.batch->to_json()).toJson(QJsonDocument::Compact));
                    active_session_sync_request_ = reply;
                    connect(reply, &QNetworkReply::finished, this,
                            [this, reply, identity, endpoint, token, batch = *pending.batch] {
                        if (active_session_sync_request_ != reply) {
                            reply->deleteLater();
                            return;
                        }
                        active_session_sync_request_ = nullptr;
                        const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
                        const auto payload = reply->readAll();
                        const auto network_error = reply->error();
                        const auto network_message = reply->errorString();
                        reply->deleteLater();
                        QJsonParseError parse_error;
                        const auto document = QJsonDocument::fromJson(payload, &parse_error);
                        const auto response = document.isObject() ? document.object() : QJsonObject{};
                        if (network_error != QNetworkReply::NoError || status < 200 || status >= 300
                            || parse_error.error != QJsonParseError::NoError
                            || !response.value("ok").toBool()
                            || response.value("batch_id").toString() != batch.batch_id
                            || response.value("device_sequence").toVariant().toULongLong()
                                != batch.device_sequence) {
                            set_session_sync_state(
                                QString("同步未确认，待发批次已保留，可安全重试（HTTP %1）：%2")
                                    .arg(status).arg(network_message), true);
                            session_sync_button_->setEnabled(true);
                            session_pull_button_->setEnabled(true);
                            return;
                        }
                        QString error;
                        if (!acknowledge_session_index_batch(
                                session_outbox_path(), identity, batch, &error)) {
                            set_session_sync_state(
                                "服务已接受此批次，但本机确认记录未能保存。再次同步会安全重放该批次。 "
                                    + error,
                                true);
                            session_sync_button_->setEnabled(true);
                            session_pull_button_->setEnabled(true);
                            return;
                        }
                        const auto cached = read_cached_session_indexes(
                            session_outbox_path(), identity.account_id);
                        if (!cached.ok()) {
                            set_session_sync_state(cached.error, true);
                            session_sync_button_->setEnabled(true);
                            session_pull_button_->setEnabled(true);
                            return;
                        }
                        pull_session_index_page(endpoint, identity.account_id, token, cached.cursor);
                    });
                });
        watcher->setFuture(QtConcurrent::run([] { return read_local_sessions(); }));
    }

    void pull_session_index_page(
        QUrl endpoint,
        const QString& account_id,
        const QByteArray& token,
        quint64 cursor) {
        endpoint.setPath("/session-index/changes");
        QUrlQuery query;
        query.addQueryItem("cursor", QString::number(cursor));
        query.addQueryItem("limit", "500");
        endpoint.setQuery(query);
        QNetworkRequest request(endpoint);
        request.setTransferTimeout(15000);
        request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
        request.setRawHeader("Accept", "application/json");
        request.setRawHeader("x-team-device-token", token);
        set_session_sync_state(
            QString("正在拉取跨设备索引变更（游标 %1）…").arg(QString::number(cursor)), false);
        auto* reply = network_->get(request);
        active_session_pull_request_ = reply;
        connect(reply, &QNetworkReply::finished, this,
                [this, reply, endpoint, account_id, token, cursor] {
            if (active_session_pull_request_ != reply) {
                reply->deleteLater();
                return;
            }
            active_session_pull_request_ = nullptr;
            const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const auto payload = reply->readAll();
            const auto network_error = reply->error();
            const auto network_message = reply->errorString();
            reply->deleteLater();
            QJsonParseError parse_error;
            const auto document = QJsonDocument::fromJson(payload, &parse_error);
            if (network_error != QNetworkReply::NoError || status < 200 || status >= 300
                || parse_error.error != QJsonParseError::NoError || !document.isObject()) {
                set_session_sync_state(
                    QString("跨设备索引读取失败（HTTP %1）：%2。已缓存游标未推进，可安全重试。")
                        .arg(status).arg(network_message), true);
                session_sync_button_->setEnabled(true);
                session_pull_button_->setEnabled(true);
                return;
            }

            const auto response = document.object();
            const auto response_cursor_value = response.value("cursor");
            const auto watermark_value = response.value("high_watermark");
            const auto response_cursor = response_cursor_value.toDouble(-1);
            const auto watermark = watermark_value.toDouble(-1);
            if (!response.value("ok").toBool() || response.value("account_id").toString() != account_id
                || !response.value("changes").isArray() || !response_cursor_value.isDouble()
                || !watermark_value.isDouble() || response_cursor < static_cast<double>(cursor)
                || response_cursor > 9007199254740991.0
                || watermark < response_cursor || watermark > 9007199254740991.0
                || std::floor(response_cursor) != response_cursor || std::floor(watermark) != watermark
                || !response.value("has_more").isBool()) {
                set_session_sync_state("服务端分页响应账号或游标不匹配，已拒绝应用。", true);
                session_sync_button_->setEnabled(true);
                session_pull_button_->setEnabled(true);
                return;
            }
            const auto next_cursor = static_cast<quint64>(response_cursor);
            const auto changes = response.value("changes").toArray();
            if (response.value("has_more").toBool()
                && (changes.isEmpty() || next_cursor <= cursor)) {
                set_session_sync_state("服务端分页游标未前进，停止拉取以等待安全重试。", true);
                session_sync_button_->setEnabled(true);
                session_pull_button_->setEnabled(true);
                return;
            }
            const auto cached_page = apply_session_index_changes(
                session_outbox_path(), account_id, changes, next_cursor);
            if (!cached_page.ok()) {
                set_session_sync_state(cached_page.error, true);
                session_sync_button_->setEnabled(true);
                session_pull_button_->setEnabled(true);
                return;
            }
            show_remote_session_indexes(cached_page.records, cached_page.cursor, {});
            if (response.value("has_more").toBool()) {
                pull_session_index_page(
                    endpoint, account_id, token, next_cursor);
                return;
            }
            set_session_sync_state(
                QString("跨设备索引已更新，现有 %1 条记录，服务端游标 %2。")
                    .arg(cached_page.records.size()).arg(QString::number(cached_page.cursor)), false);
            session_sync_button_->setEnabled(true);
            session_pull_button_->setEnabled(true);
        });
    }

    QNetworkAccessManager* network_{};
    QPointer<QNetworkReply> active_task_write_request_{};
    QNetworkReply* active_task_request_{};
    QNetworkReply* active_session_sync_request_{};
    QNetworkReply* active_session_pull_request_{};
    QLineEdit* endpoint_input_{};
    QLineEdit* token_input_{};
    QLineEdit* task_actor_input_{};
    QLineEdit* team_endpoint_input_{};
    QLabel* team_state_{};
    QTreeWidget* team_roster_{};
    QLabel* team_detail_{};
    QPushButton* open_member_task_button_{};
    QPushButton* revoke_device_button_{};
    QBoxLayout* team_connection_row_{};
    QUrl credential_endpoint_;
    QUrl owner_credential_endpoint_;
    QString roster_device_id_;
    bool pairing_in_progress_{};
    bool roster_request_in_progress_{};
    bool roster_refresh_pending_{};
    bool assignment_roster_pending_{};
    QLabel* task_state_{};
    QVBoxLayout* task_cards_layout_{};
    QLabel* service_status_{};
    CustomerPage* customer_page_{};
    QStackedWidget* pages_{};
    std::array<QPushButton*, 4> navigation_buttons_{};
    QLabel* session_state_{};
    QVBoxLayout* session_cards_layout_{};
    QPushButton* session_refresh_{};
    QPushButton* session_sync_button_{};
    QPushButton* session_pull_button_{};
    QLineEdit* session_account_input_{};
    QLineEdit* session_device_input_{};
    QLineEdit* session_token_input_{};
    bool session_scan_running_{};
    QBoxLayout* root_layout_{};
    QFrame* navigation_{};
    QComboBox* mobile_page_selector_{};
    QBoxLayout* connection_row_{};
    QBoxLayout* task_actions_{};
    QBoxLayout* identity_row_{};
};

}  // namespace

int main(int argc, char* argv[]) {
    QApplication application(argc, argv);
    QCoreApplication::setOrganizationName("Agents-PC Team");
    TeamClientWindow window;
    window.show();
    return application.exec();
}
