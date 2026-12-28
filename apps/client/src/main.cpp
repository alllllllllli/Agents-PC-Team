#include "agents_pc_team/team_model.hpp"
#include "local_sessions.hpp"
#include "session_index_sync.hpp"

#include <QApplication>
#include <QByteArray>
#include <QBoxLayout>
#include <QComboBox>
#include <QCryptographicHash>
#include <QDateTime>
#include <QDialog>
#include <QDir>
#include <QFutureWatcher>
#include <QFont>
#include <QFrame>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QHBoxLayout>
#include <QInputDialog>
#include <QLabel>
#include <QLineEdit>
#include <QMainWindow>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QPushButton>
#include <QPointer>
#include <QResizeEvent>
#include <QScrollArea>
#include <QSettings>
#include <QSizePolicy>
#include <QStandardPaths>
#include <QStackedWidget>
#include <QStringList>
#include <QTimer>
#include <QTextEdit>
#include <QUrl>
#include <QUrlQuery>
#include <QUuid>
#include <QVBoxLayout>
#include <QWidget>
#include <QtConcurrent/QtConcurrentRun>

#include <array>
#include <optional>
#include <string>
#include <vector>

namespace {

using agents_pc_team::contracts::Agent;
using agents_pc_team::contracts::AgentRole;
using agents_pc_team::contracts::AgentStatus;
using agents_pc_team::contracts::Device;
using agents_pc_team::contracts::Task;
using agents_pc_team::contracts::TaskLifecycle;

struct PreviewData {
    std::vector<Agent> agents;
    std::vector<Device> devices;
    std::vector<Task> tasks;
};

PreviewData make_preview_data() {
    PreviewData data;

    Device workstation{"device-windows", "team-preview", "Windows 主机", "Windows"};
    workstation.presence = agents_pc_team::contracts::DevicePresence::online;
    workstation.agent_ids = {"agent-lead", "agent-desktop"};

    Device android{"device-android", "team-preview", "Android 手机", "Android"};
    android.presence = agents_pc_team::contracts::DevicePresence::unknown;
    android.agent_ids = {"agent-mobile"};
    data.devices = {workstation, android};

    Agent lead{"agent-lead", "team-preview", "主 Agent", AgentRole::lead};
    lead.device_id = workstation.id;
    lead.status = AgentStatus::working;
    lead.capabilities = {"任务拆解", "协调", "验收"};

    Agent desktop{"agent-desktop", "team-preview", "桌面成员", AgentRole::member};
    desktop.parent_agent_id = lead.id;
    desktop.device_id = workstation.id;
    desktop.status = AgentStatus::working;
    desktop.capabilities = {"代码实现", "Windows"};

    Agent mobile{"agent-mobile", "team-preview", "移动成员", AgentRole::member};
    mobile.parent_agent_id = lead.id;
    mobile.device_id = android.id;
    mobile.status = AgentStatus::offline;
    mobile.capabilities = {"Android", "验证"};

    data.agents = {lead, desktop, mobile};

    Task client_task;
    client_task.id = "task-client-preview";
    client_task.team_id = "team-preview";
    client_task.title = "完善原生客户端团队视图";
    client_task.brief = "展示成员层级、设备归属和任务进度。";
    client_task.lifecycle = TaskLifecycle::working;
    client_task.created_by_agent_id = lead.id;
    client_task.assigned_agent_id = desktop.id;
    client_task.assigned_device_id = workstation.id;

    Task pairing_task;
    pairing_task.id = "task-device-pairing";
    pairing_task.team_id = "team-preview";
    pairing_task.title = "接入 Android 设备配对";
    pairing_task.brief = "配对协议与产品认证接线待实现。";
    pairing_task.lifecycle = TaskLifecycle::open;
    pairing_task.created_by_agent_id = lead.id;
    pairing_task.assigned_agent_id = mobile.id;
    pairing_task.assigned_device_id = android.id;

    data.tasks = {client_task, pairing_task};
    return data;
}

QString status_text(AgentStatus status) {
    switch (status) {
    case AgentStatus::idle: return "空闲";
    case AgentStatus::working: return "工作中";
    case AgentStatus::waiting: return "等待回复";
    case AgentStatus::blocked: return "遇到问题";
    case AgentStatus::offline: return "离线";
    case AgentStatus::unknown: return "未知";
    }
    return "未知";
}

QString lifecycle_text(TaskLifecycle lifecycle) {
    switch (lifecycle) {
    case TaskLifecycle::open: return "待处理";
    case TaskLifecycle::claimed: return "已接手";
    case TaskLifecycle::working: return "进行中";
    case TaskLifecycle::blocked: return "受阻";
    case TaskLifecycle::done: return "已完成";
    case TaskLifecycle::canceled: return "已取消";
    }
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

QString role_text(AgentRole role) {
    switch (role) {
    case AgentRole::lead: return "主 Agent";
    case AgentRole::member: return "固定成员";
    case AgentRole::subagent: return "临时子 Agent";
    }
    return "成员";
}

QString device_name(const PreviewData& data, const std::optional<std::string>& device_id) {
    if (!device_id) return "未分配设备";
    for (const auto& device : data.devices) {
        if (device.id == *device_id) return QString::fromStdString(device.display_name);
    }
    return "未知设备";
}

QString assigned_agent_name(const PreviewData& data, const std::optional<std::string>& agent_id) {
    if (!agent_id) return "未分派";
    for (const auto& agent : data.agents) {
        if (agent.id == *agent_id) return QString::fromStdString(agent.display_name);
    }
    return "未知成员";
}

class TeamClientWindow final : public QMainWindow {
public:
    TeamClientWindow() : data_(make_preview_data()), network_(new QNetworkAccessManager(this)) {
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

        pages_->addWidget(make_page(
            "客服",
            "客服入口已就位",
            "团队服务连接后，需求沟通、进度和待你决定的事项会显示在这里。"));
        pages_->addWidget(make_team_page());
        pages_->addWidget(make_tasks_page());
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
            QFrame#navigation, QFrame#page, QFrame#agentCard, QFrame#taskCard {
                background: #ffffff;
                border: 1px solid #e4e7ec;
                border-radius: 12px;
            }
            QLabel#muted { color: #687386; }
            QLabel#sampleBadge { color: #825b12; background: #fff4d6; padding: 5px 8px; border-radius: 7px; }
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
        set_task_state("填写协调服务地址后刷新任务。服务密钥只保留在当前进程内，创建和认领需要写权限。", false);
    }

private:
    void update_responsive_layout() {
        if (navigation_ == nullptr || mobile_page_selector_ == nullptr || root_layout_ == nullptr) return;
        const bool compact = width() < 760;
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
        if (identity_row_ != nullptr) {
            identity_row_->setDirection(compact ? QBoxLayout::TopToBottom : QBoxLayout::LeftToRight);
            session_account_input_->setMinimumHeight(compact ? 42 : 0);
            session_device_input_->setMinimumHeight(compact ? 42 : 0);
        }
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

    QWidget* make_page(const QString& title, const QString& heading, const QString& detail) {
        auto* page = new QFrame(this);
        page->setObjectName("page");
        auto* layout = new QVBoxLayout(page);
        layout->setContentsMargins(28, 28, 28, 28);
        layout->setSpacing(12);

        auto* page_title = new QLabel(title, page);
        page_title->setObjectName("pageTitle");
        auto* message = new QLabel(heading, page);
        auto* description = new QLabel(detail, page);
        description->setObjectName("muted");
        description->setWordWrap(true);

        layout->addWidget(page_title);
        layout->addSpacing(16);
        layout->addWidget(message);
        layout->addWidget(description);
        layout->addStretch();
        return page;
    }

    QWidget* make_team_page() {
        auto* page = make_page("团队", "", "");
        auto* layout = qobject_cast<QVBoxLayout*>(page->layout());
        auto* heading = qobject_cast<QLabel*>(layout->itemAt(2)->widget());
        auto* detail = qobject_cast<QLabel*>(layout->itemAt(3)->widget());
        heading->setText("固定成员与设备归属");
        detail->setText("团队服务连接前显示本机预览数据，不代表真实在线状态。");

        auto* badge = new QLabel("本机预览", page);
        badge->setObjectName("sampleBadge");
        badge->setSizePolicy(QSizePolicy::Maximum, QSizePolicy::Fixed);
        layout->insertWidget(4, badge, 0, Qt::AlignLeft);

        auto* cards = new QVBoxLayout();
        cards->setSpacing(10);
        for (const auto& agent : data_.agents) {
            cards->addWidget(make_agent_card(agent));
        }
        layout->insertLayout(5, cards);
        return page;
    }

    QWidget* make_agent_card(const Agent& agent) {
        auto* card = new QFrame(this);
        card->setObjectName("agentCard");
        auto* layout = new QVBoxLayout(card);
        layout->setContentsMargins(16, 12, 16, 12);
        layout->setSpacing(5);

        auto* title = new QLabel(QString::fromStdString(agent.display_name), card);
        title->setObjectName("cardTitle");
        const auto parent_name = agent.parent_agent_id
            ? assigned_agent_name(data_, agent.parent_agent_id)
            : QString("团队入口");
        auto* relation = new QLabel(
            QString("%1 · 归属：%2").arg(role_text(agent.role), parent_name), card);
        relation->setObjectName("muted");
        auto* device = new QLabel(
            QString("设备：%1 · 状态：%2")
                .arg(device_name(data_, agent.device_id), status_text(agent.status)), card);
        device->setObjectName("muted");
        auto* current_task = new QLabel(
            QString("当前任务：%1").arg(assigned_task_title(data_, agent.id)), card);
        current_task->setObjectName("muted");
        auto* capabilities = new QLabel(
            QString("专长：%1").arg(QString::fromStdString(join_capabilities(agent.capabilities))), card);
        capabilities->setObjectName("muted");

        layout->addWidget(title);
        layout->addWidget(relation);
        layout->addWidget(device);
        layout->addWidget(current_task);
        layout->addWidget(capabilities);
        return card;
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
        auto* detail = new QLabel("从任务服务读取真实任务状态。负责人显示服务记录的会话标识，设备映射尚未接入。", page);
        detail->setObjectName("muted");
        detail->setWordWrap(true);

        connection_row_ = new QBoxLayout(QBoxLayout::LeftToRight);
        endpoint_input_ = new QLineEdit(page);
        endpoint_input_->setPlaceholderText("协调服务地址，例如 http://127.0.0.1:13090");
        token_input_ = new QLineEdit(page);
        token_input_->setPlaceholderText("服务密钥（写操作需写权限，当前进程内）");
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
        auto* task_actions = new QHBoxLayout();
        auto* create_task = new QPushButton("新建任务", page);
        auto* claim_task = new QPushButton("认领任务 ID…", page);
        connect(create_task, &QPushButton::clicked, this, [this] { create_service_task(); });
        connect(claim_task, &QPushButton::clicked, this, [this] { prompt_claim_task(); });
        task_actions->addWidget(create_task, 0, Qt::AlignLeft);
        task_actions->addWidget(claim_task, 0, Qt::AlignLeft);
        task_actions->addStretch();
        layout->addLayout(task_actions);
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

    bool valid_task_write_settings(QUrl* endpoint) {
        *endpoint = QUrl(endpoint_input_->text().trimmed());
        if (!endpoint->isValid() || endpoint->host().isEmpty()
            || (endpoint->scheme() != "http" && endpoint->scheme() != "https")) {
            set_task_state("请输入有效的 HTTP 或 HTTPS 协调服务地址。", true);
            return false;
        }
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
        const QString& pending_request_key = {}) {
        if (active_task_write_request_ != nullptr) {
            set_task_state("上一项任务操作仍在进行，请稍后再试。", true);
            return;
        }
        QUrl endpoint;
        if (!valid_task_write_settings(&endpoint)) return;
        endpoint.setPath(path);
        endpoint.setQuery(QUrlQuery());
        QNetworkRequest request(endpoint);
        request.setTransferTimeout(10000);
        request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
        request.setRawHeader("Accept", "application/json");
        request.setRawHeader("x-team-token", token_input_->text().trimmed().toUtf8());
        set_task_state("正在提交任务操作…", false);
        auto* reply = network_->post(request, QJsonDocument(body).toJson(QJsonDocument::Compact));
        active_task_write_request_ = reply;
        connect(reply, &QNetworkReply::finished, this,
                [this, reply, success_message, pending_request_key] {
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
                set_task_state(message, true);
                return;
            }
            const auto response = document.object();
            if (!response.value("ok").toBool()) {
                const auto error = response.value("error").toObject();
                const auto service_message = error.value("message").toString("协调服务拒绝了任务操作。");
                const auto hint = error.value("hint").toString();
                set_task_state(hint.isEmpty() ? service_message : service_message + "\n" + hint, true);
                return;
            }
            if (!pending_request_key.isEmpty()) {
                QSettings settings;
                settings.remove(pending_request_key);
            }
            set_task_state(success_message, false);
            load_tasks();
        });
    }

    void create_service_task() {
        if (active_task_write_request_ != nullptr) {
            set_task_state("上一项任务操作仍在进行，请稍后再试。", true);
            return;
        }
        QUrl endpoint;
        if (!valid_task_write_settings(&endpoint)) return;

        QDialog dialog(this);
        dialog.setWindowTitle("新建任务");
        dialog.resize(520, 440);
        auto* layout = new QVBoxLayout(&dialog);
        auto* title = new QLineEdit(&dialog);
        title->setPlaceholderText("任务标题（必填，最多 200 字）");
        auto* brief = new QTextEdit(&dialog);
        brief->setPlaceholderText("背景与执行要求（最多 4000 字）");
        auto* acceptance = new QTextEdit(&dialog);
        acceptance->setPlaceholderText("验收标准（最多 4000 字）");
        auto* buttons = new QHBoxLayout();
        auto* cancel = new QPushButton("取消", &dialog);
        auto* submit = new QPushButton("创建", &dialog);
        buttons->addStretch();
        buttons->addWidget(cancel);
        buttons->addWidget(submit);
        layout->addWidget(new QLabel("标题", &dialog));
        layout->addWidget(title);
        layout->addWidget(new QLabel("说明", &dialog));
        layout->addWidget(brief, 1);
        layout->addWidget(new QLabel("验收", &dialog));
        layout->addWidget(acceptance, 1);
        layout->addLayout(buttons);
        connect(cancel, &QPushButton::clicked, &dialog, &QDialog::reject);
        connect(submit, &QPushButton::clicked, &dialog, &QDialog::accept);
        if (dialog.exec() != QDialog::Accepted) return;

        const auto title_text = title->text().trimmed();
        const auto brief_text = brief->toPlainText().trimmed();
        const auto acceptance_text = acceptance->toPlainText().trimmed();
        if (title_text.isEmpty() || title_text.size() > 200
            || brief_text.size() > 4000 || acceptance_text.size() > 4000) {
            set_task_state("标题不能为空且最多 200 字，说明和验收最多 4000 字。", true);
            return;
        }

        QJsonObject body;
        body.insert("title", title_text);
        if (!brief_text.isEmpty()) body.insert("brief", brief_text);
        if (!acceptance_text.isEmpty()) body.insert("acceptance", acceptance_text);
        body.insert("actor", task_actor_input_->text().trimmed());
        QJsonObject fingerprint_input = body;
        fingerprint_input.insert("service", endpoint_input_->text().trimmed());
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
                set_task_state("无法保存本次创建请求编号，已取消提交以避免重试时创建重复任务。", true);
                return;
            }
        }
        body.insert("requestId", request_id);
        send_task_write("/task/create", body, "任务已创建。", pending_request_key);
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

    void load_tasks() {
        if (active_task_request_ != nullptr) {
            active_task_request_->abort();
            active_task_request_->deleteLater();
            active_task_request_ = nullptr;
        }

        QUrl endpoint(endpoint_input_->text().trimmed());
        if (!endpoint.isValid() || endpoint.host().isEmpty()
            || (endpoint.scheme() != "http" && endpoint.scheme() != "https")) {
            clear_task_cards();
            set_task_state("请输入有效的 HTTP 或 HTTPS 协调服务地址。", true);
            set_service_status("服务地址无效");
            return;
        }
        QSettings settings;
        settings.setValue("coordination/endpoint", endpoint_input_->text().trimmed());
        endpoint.setPath("/task/list");
        QUrlQuery query;
        query.addQueryItem("limit", "100");
        endpoint.setQuery(query);

        QNetworkRequest request(endpoint);
        request.setTransferTimeout(10000);
        request.setRawHeader("Accept", "application/json");
        if (!token_input_->text().isEmpty()) {
            request.setRawHeader("x-team-token", token_input_->text().toUtf8());
        }
        clear_task_cards();
        set_task_state("正在读取任务…", false);
        auto* reply = network_->get(request);
        active_task_request_ = reply;
        connect(reply, &QNetworkReply::finished, this, [this, reply] {
            if (active_task_request_ != reply) {
                reply->deleteLater();
                return;
            }
            active_task_request_ = nullptr;
            if (reply == nullptr) return;

            const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const auto payload = reply->readAll();
            const auto network_error = reply->error();
            const auto network_message = reply->errorString();
            reply->deleteLater();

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
            if (task_cards_layout_->count() == 0) {
                set_task_state("服务已连接，目前没有任务。", false);
            } else {
                set_task_state(QString("已从协调服务读取 %1 条任务。团队成员和设备在线状态仍来自独立的本机预览。")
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
        title->setObjectName("cardTitle");
        auto* brief = new QLabel(task.value("brief").toString(), card);
        brief->setWordWrap(true);
        const auto owner = task.value("owner_session").toString(
            task.value("lease_owner").toString(task.value("created_by").toString("未记录")));
        const auto status = lifecycle_text(task.value("lifecycle").toString());
        const auto revision = task.value("revision").toVariant().toLongLong() != 0
            ? task.value("revision").toVariant().toLongLong()
            : task.value("version").toVariant().toLongLong();
        const auto stale = task.value("stale").toInt() != 0;
        auto* metadata = new QLabel(
            QString("负责人会话：%1 · 状态：%2 · 修订：%3%4 · 设备归属待接入")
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

    void show_task_details(const QString& task_id) {
        QUrl endpoint(endpoint_input_->text().trimmed());
        if (!endpoint.isValid() || endpoint.host().isEmpty()
            || (endpoint.scheme() != "http" && endpoint.scheme() != "https")) {
            set_task_state("请输入有效的 HTTP 或 HTTPS 协调服务地址。", true);
            return;
        }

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

        endpoint.setPath("/task/get");
        QUrlQuery query;
        query.addQueryItem("taskId", task_id);
        endpoint.setQuery(query);
        QNetworkRequest request(endpoint);
        request.setTransferTimeout(10000);
        request.setRawHeader("Accept", "application/json");
        if (!token_input_->text().isEmpty()) {
            request.setRawHeader("x-team-token", token_input_->text().toUtf8());
        }

        auto* reply = network_->get(request);
        QPointer<QDialog> dialog_guard(dialog);
        connect(reply, &QNetworkReply::finished, this,
                [this, reply, dialog_guard, task_id, endpoint] {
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
            heading_label->setText(task.value("title").toString(task_id));
            auto* details_layout = qobject_cast<QVBoxLayout*>(
                dialog_guard->findChild<QScrollArea*>()->widget()->layout());
            const auto add_detail = [dialog_guard, details_layout](const QString& label, const QString& value) {
                auto* row = new QLabel(QString("%1\n%2").arg(label, value), dialog_guard);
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
            auto* evidence_heading = new QLabel("验收证据", dialog_guard);
            evidence_heading->setObjectName("cardTitle");
            details_layout->addWidget(evidence_heading);

            auto evidence_endpoint = endpoint;
            evidence_endpoint.setPath("/task/evidence");
            QUrlQuery evidence_query;
            evidence_query.addQueryItem("taskId", task_id);
            evidence_endpoint.setQuery(evidence_query);
            QNetworkRequest evidence_request(evidence_endpoint);
            evidence_request.setTransferTimeout(10000);
            evidence_request.setRawHeader("Accept", "application/json");
            if (!token_input_->text().isEmpty()) {
                evidence_request.setRawHeader("x-team-token", token_input_->text().toUtf8());
            }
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
            "读取 OpenCode、WorkBuddy、Codex 和 DeepSeek Harness 的本机会话索引。此页只显示元数据，不读取会话正文。",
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
        session_token_input_->setPlaceholderText("此设备的 session-index 凭证");
        session_token_input_->setEchoMode(QLineEdit::Password);
        auto* identity_detail = new QLabel(
            "会话索引只同步来源、会话标识、修订、大小和更新时间。协调服务凭证由设备配置提供。", page);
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
        layout->addWidget(session_token_input_);
        layout->addWidget(identity_detail);
        layout->addWidget(session_sync_button_, 0, Qt::AlignLeft);
        session_pull_button_ = new QPushButton("更新跨设备索引", page);
        connect(session_pull_button_, &QPushButton::clicked, this,
                [this] { refresh_remote_session_indexes(); });
        layout->addWidget(session_pull_button_, 0, Qt::AlignLeft);
        layout->addWidget(refresh, 0, Qt::AlignLeft);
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
        QUrl endpoint(endpoint_input_->text().trimmed());
        if (!endpoint.isValid() || endpoint.host().isEmpty()
            || (endpoint.scheme() != "http" && endpoint.scheme() != "https")) {
            set_session_sync_state("请先填写有效的协调服务地址。", true);
            return;
        }
        if (account_id.isEmpty() || device_id.isEmpty() || token.isEmpty()) {
            set_session_sync_state("请填写账号标识、设备标识和此设备的 session-index 凭证。", true);
            return;
        }
        if (endpoint.scheme() != "https" && endpoint.host() != "127.0.0.1"
            && endpoint.host() != "localhost" && endpoint.host() != "::1") {
            set_session_sync_state("远程同步需要 HTTPS 服务地址。", true);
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
        QUrl endpoint(endpoint_text);
        if (!endpoint.isValid() || endpoint.host().isEmpty()
            || (endpoint.scheme() != "http" && endpoint.scheme() != "https")) {
            set_session_sync_state("请先在“任务”页面填写有效的协调服务地址。", true);
            return;
        }
        if (identity.account_id.isEmpty() || identity.device_id.isEmpty()
            || session_token_input_->text().trimmed().isEmpty()) {
            set_session_sync_state("请填写账号标识、设备标识和此设备的 session-index 凭证。", true);
            return;
        }
        if (endpoint.scheme() != "https" && endpoint.host() != "127.0.0.1"
            && endpoint.host() != "localhost" && endpoint.host() != "::1") {
            set_session_sync_state("远程同步需要 HTTPS 服务地址。", true);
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
                [this, watcher, identity, endpoint] {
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
                        pull_session_index_page(
                            endpoint, identity.account_id,
                            session_token_input_->text().trimmed().toUtf8(), cached.cursor);
                        return;
                    }

                    auto sync_endpoint = endpoint;
                    sync_endpoint.setPath("/session-index/sync");
                    sync_endpoint.setQuery(QUrlQuery());
                    QNetworkRequest request(sync_endpoint);
                    request.setTransferTimeout(15000);
                    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
                    request.setRawHeader("Accept", "application/json");
                    request.setRawHeader(
                        "x-team-device-token", session_token_input_->text().trimmed().toUtf8());
                    set_session_sync_state(
                        QString("正在同步 %1 条索引记录…")
                            .arg(QString::number(pending.batch->sessions.size())), false);
                    auto* reply = network_->post(
                        request, QJsonDocument(pending.batch->to_json()).toJson(QJsonDocument::Compact));
                    active_session_sync_request_ = reply;
                    connect(reply, &QNetworkReply::finished, this,
                            [this, reply, identity, endpoint, batch = *pending.batch] {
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
                        pull_session_index_page(
                            endpoint, identity.account_id,
                            session_token_input_->text().trimmed().toUtf8(), cached.cursor);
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

    QWidget* make_task_card(const Task& task) {
        auto* card = new QFrame(this);
        card->setObjectName("taskCard");
        auto* layout = new QVBoxLayout(card);
        layout->setContentsMargins(16, 12, 16, 12);
        layout->setSpacing(5);

        auto* title = new QLabel(QString::fromStdString(task.title), card);
        title->setObjectName("cardTitle");
        auto* brief = new QLabel(QString::fromStdString(task.brief), card);
        brief->setWordWrap(true);
        auto* owner = new QLabel(
            QString("负责人：%1 · 设备：%2 · %3")
                .arg(assigned_agent_name(data_, task.assigned_agent_id),
                     device_name(data_, task.assigned_device_id),
                     lifecycle_text(task.lifecycle)), card);
        owner->setObjectName("muted");

        layout->addWidget(title);
        layout->addWidget(brief);
        layout->addWidget(owner);
        return card;
    }

    static std::string join_capabilities(const std::vector<std::string>& capabilities) {
        std::string joined;
        for (const auto& capability : capabilities) {
            if (!joined.empty()) joined += "、";
            joined += capability;
        }
        return joined;
    }

    static QString assigned_task_title(const PreviewData& data, const std::string& agent_id) {
        for (const auto& task : data.tasks) {
            if (task.assigned_agent_id && *task.assigned_agent_id == agent_id) {
                return QString::fromStdString(task.title);
            }
        }
        return "无当前任务";
    }

    PreviewData data_;
    QNetworkAccessManager* network_{};
    QPointer<QNetworkReply> active_task_write_request_{};
    QNetworkReply* active_task_request_{};
    QNetworkReply* active_session_sync_request_{};
    QNetworkReply* active_session_pull_request_{};
    QLineEdit* endpoint_input_{};
    QLineEdit* token_input_{};
    QLineEdit* task_actor_input_{};
    QLabel* task_state_{};
    QVBoxLayout* task_cards_layout_{};
    QLabel* service_status_{};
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
    QBoxLayout* identity_row_{};
};

}  // namespace

int main(int argc, char* argv[]) {
    QApplication application(argc, argv);
    TeamClientWindow window;
    window.show();
    return application.exec();
}
