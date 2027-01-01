#include "web_window.hpp"
#include "coordination_network.hpp"
#include "customer_page.hpp"

#include <QAbstractButton>
#include <QBoxLayout>
#include <QCheckBox>
#include <QComboBox>
#include <QDialog>
#include <QEventLoop>
#include <QFormLayout>
#include <QInputDialog>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLabel>
#include <QMetaObject>
#include <QPushButton>
#include <QScrollArea>
#include <QStackedWidget>
#include <QTextEdit>
#include <QTreeWidget>

#include <cmath>
#include <utility>

namespace {

constexpr auto id_property = "agentsPcHtmlControl";

QString widget_label(const QWidget* widget) {
    const auto name = widget->accessibleName();
    if (!name.isEmpty()) return name;
    if (const auto* input = qobject_cast<const QLineEdit*>(widget)) return input->placeholderText();
    if (const auto* input = qobject_cast<const QTextEdit*>(widget)) return input->placeholderText();
    return {};
}

QString tree_row_id(const QTreeWidgetItem* item, int index, const QString& parent_id) {
    const auto id = item->data(0, Qt::UserRole).toString();
    return id.isEmpty() ? parent_id + '/' + QString::number(index) : id;
}

QJsonObject tree_row(const QTreeWidget* tree, QTreeWidgetItem* item, int index, const QString& parent_id) {
    const auto id = tree_row_id(item, index, parent_id);
    QJsonArray cells;
    for (int column = 0; column < tree->columnCount(); ++column) cells.append(item->text(column));
    QJsonArray children;
    for (int child = 0; child < item->childCount(); ++child) {
        children.append(tree_row(tree, item->child(child), child, id));
    }
    return {{"id", id}, {"cells", cells}, {"children", children},
            {"selected", item == tree->currentItem()}};
}

QTreeWidgetItem* find_tree_row(QTreeWidgetItem* parent, const QString& parent_id, const QString& target) {
    for (int index = 0; index < parent->childCount(); ++index) {
        auto* child = parent->child(index);
        const auto id = tree_row_id(child, index, parent_id);
        if (id == target) return child;
        if (auto* found = find_tree_row(child, id, target)) return found;
    }
    return nullptr;
}

bool integer_between(const QJsonValue& value, int lower, int upper) {
    if (!value.isDouble()) return false;
    const double number = value.toDouble();
    return number >= lower && number <= upper && std::floor(number) == number;
}

void set_primary(QPushButton* button) {
    button->setProperty("primaryAction", true);
    button->setDefault(true);
}

}  // namespace

WebWindow* WebWindow::instance_ = nullptr;

WebWindow::WebWindow(QStackedWidget* pages, CustomerPage* customer, CoordinationNetwork* network, QLabel* service_status,
                     std::function<void(int)> navigate,
                     std::function<QJsonObject()> setup_state, std::function<void(const QString&)> setup_action,
                     QList<QWidget*> settings_fields, QObject* parent)
    : QObject(parent), pages_(pages), customer_(customer), network_(network), service_status_(service_status),
      navigate_(std::move(navigate)),
      setup_state_(std::move(setup_state)), setup_action_(std::move(setup_action)),
      settings_fields_(std::move(settings_fields)) {
    Q_ASSERT(!instance_);
    instance_ = this;
}

WebWindow::~WebWindow() {
    instance_ = nullptr;
}

QString WebWindow::register_widget(QWidget* widget) {
    const auto existing = widget->property(id_property).toString();
    if (!existing.isEmpty()) return existing;
    const auto id = QString::number(next_id_++);
    widget->setProperty(id_property, id);
    controls_.insert(id, widget);
    connect(widget, &QObject::destroyed, this, [this, id] { controls_.remove(id); });
    return id;
}

QJsonArray WebWindow::layout_content(QLayout* layout) {
    QJsonArray result;
    if (!layout) return result;
    if (auto* form = qobject_cast<QFormLayout*>(layout)) {
        for (int row = 0; row < form->rowCount(); ++row) {
            auto* label_item = form->itemAt(row, QFormLayout::LabelRole);
            auto* field_item = form->itemAt(row, QFormLayout::FieldRole);
            auto* spanning_item = form->itemAt(row, QFormLayout::SpanningRole);
            QJsonObject field;
            if (field_item && field_item->widget()) field = widget_state(field_item->widget());
            if (field_item && field_item->layout()) field = layout_state(field_item->layout());
            if (spanning_item && spanning_item->widget()) field = widget_state(spanning_item->widget());
            if (spanning_item && spanning_item->layout()) field = layout_state(spanning_item->layout());
            QJsonObject label;
            if (label_item && label_item->widget()) label = widget_state(label_item->widget());
            if (!field.isEmpty() || !label.isEmpty()) {
                result.append(QJsonObject{{"label", label}, {"field", field}});
            }
        }
        return result;
    }
    for (int index = 0; index < layout->count(); ++index) {
        auto* item = layout->itemAt(index);
        QJsonObject node;
        if (item->widget()) node = widget_state(item->widget());
        if (item->layout()) node = layout_state(item->layout());
        if (!node.isEmpty()) result.append(node);
    }
    return result;
}

QJsonObject WebWindow::layout_state(QLayout* layout) {
    const auto contents = layout_content(layout);
    if (contents.isEmpty()) return {};
    if (qobject_cast<QFormLayout*>(layout)) return {{"type", "form"}, {"rows", contents}};
    const auto* box = qobject_cast<QBoxLayout*>(layout);
    const bool horizontal = box && (box->direction() == QBoxLayout::LeftToRight
                                     || box->direction() == QBoxLayout::RightToLeft);
    return {{"type", horizontal ? "row" : "stack"}, {"children", contents}};
}

QJsonObject WebWindow::widget_state(QWidget* widget, bool include_hidden) {
    if (!widget || (!include_hidden && widget->isHidden())) return {};
    QJsonObject result{{"enabled", widget->isEnabled()}};
    const auto name = widget->objectName();
    if (!name.isEmpty()) result.insert("name", name);
    const auto role = widget->property("uiRole").toString();
    if (!role.isEmpty()) result.insert("role", role);
    if (auto* label = qobject_cast<QLabel*>(widget)) {
        if (label->text().isEmpty()) return {};
        result.insert("type", "label");
        result.insert("text", label->text());
        if (label->styleSheet().contains("#a12828")) result.insert("tone", "error");
        if (label->styleSheet().contains("#825b12")) result.insert("tone", "warning");
        return result;
    }
    if (auto* input = qobject_cast<QLineEdit*>(widget)) {
        const bool password = input->echoMode() != QLineEdit::Normal;
        result.insert("type", "input");
        result.insert("id", register_widget(widget));
        result.insert("label", widget_label(widget));
        result.insert("placeholder", input->placeholderText());
        result.insert("value", password ? QString{} : input->text());
        result.insert("password", password);
        result.insert("hasValue", !input->text().isEmpty());
        result.insert("readOnly", input->isReadOnly());
        result.insert("maxLength", input->maxLength());
        return result;
    }
    if (auto* text = qobject_cast<QTextEdit*>(widget)) {
        result.insert("type", "textarea");
        result.insert("id", register_widget(widget));
        result.insert("label", widget_label(widget));
        result.insert("placeholder", text->placeholderText());
        result.insert("value", text->toPlainText());
        result.insert("readOnly", text->isReadOnly());
        return result;
    }
    if (auto* combo = qobject_cast<QComboBox*>(widget)) {
        QJsonArray options;
        for (int index = 0; index < combo->count(); ++index) options.append(combo->itemText(index));
        result.insert("type", "select");
        result.insert("id", register_widget(widget));
        result.insert("label", widget_label(widget));
        result.insert("options", options);
        result.insert("selected", combo->currentIndex());
        return result;
    }
    if (auto* button = qobject_cast<QAbstractButton*>(widget)) {
        const auto* push_button = qobject_cast<QPushButton*>(widget);
        result.insert("type", qobject_cast<QCheckBox*>(widget) ? "check" : "button");
        result.insert("id", register_widget(widget));
        result.insert("text", button->text());
        result.insert("checked", button->isChecked());
        result.insert("checkable", button->isCheckable());
        result.insert("primary", widget->property("primaryAction").toBool()
                                       || (push_button && push_button->isDefault()));
        result.insert("danger", widget->property("dangerAction").toBool());
        return result;
    }
    if (auto* tree = qobject_cast<QTreeWidget*>(widget)) {
        QJsonArray columns;
        if (!tree->isHeaderHidden()) {
            for (int index = 0; index < tree->columnCount(); ++index) {
                columns.append(tree->headerItem()->text(index));
            }
        }
        QJsonArray rows;
        for (int index = 0; index < tree->topLevelItemCount(); ++index) {
            rows.append(tree_row(tree, tree->topLevelItem(index), index, QString{}));
        }
        result.insert("type", "tree");
        result.insert("id", register_widget(widget));
        result.insert("columns", columns);
        result.insert("rows", rows);
        return result;
    }
    if (auto* scroll = qobject_cast<QScrollArea*>(widget)) {
        QJsonArray children;
        if (const auto content = widget_state(scroll->widget()); !content.isEmpty()) children.append(content);
        result.insert("type", "items");
        result.insert("children", children);
        return result;
    }
    if (!widget->layout()) return {};
    const auto layout = layout_state(widget->layout());
    if (layout.isEmpty()) return {};
    for (auto item = layout.constBegin(); item != layout.constEnd(); ++item) {
        result.insert(item.key(), item.value());
    }
    if (name == "taskCard") result.insert("type", "card");
    return result;
}

QJsonObject WebWindow::customer_state() {
    QJsonArray threads;
    for (const auto& id : std::as_const(customer_->conversation_ids_)) {
        const auto request = customer_->conversation_requests_.value(id);
        const auto created = request.value("created_at").toInteger();
        auto updated = created;
        QJsonArray messages;
        auto add_message = [&updated, &messages](const QString& role, const QJsonValue& text, qint64 at) {
            if (text.toString().isEmpty()) return;
            messages.append(QJsonObject{{"role", role}, {"text", text}, {"at", at}});
            updated = qMax(updated, at);
        };
        add_message("user", request.value("message"), created);
        QString clarification_id;
        for (const auto& entry : request.value("clarifications").toArray()) {
            const auto round = entry.toObject();
            add_message("assistant", round.value("question"), round.value("asked_at").toInteger());
            add_message("user", round.value("answer"), round.value("answered_at").toInteger());
            clarification_id = round.value("answer").isNull() ? round.value("clarification_id").toString() : QString{};
        }
        add_message("assistant", request.value("result"), request.value("relayed_at").toInteger());
        const auto status = request.value("status").toString();
        const auto progress = request.value("task_progress").toObject();
        const auto mode = request.value("collaboration_mode").toString();
        const auto* card = customer_->conversation_cards_.value(id);
        threads.append(QJsonObject{{"id", id}, {"mode", mode == "swarm" ? "swarm" : "captain"},
            {"status", status}, {"updatedAt", updated}, {"messages", messages}, {"actions", layout_content(card->layout())},
            {"pendingReply", !customer_->owner_mode_ && !clarification_id.isEmpty() && status == "needs_clarification"},
            {"clarificationId", clarification_id},
            {"progress", progress.isEmpty() ? QString{} : QString("已验收 %1 / %2 项任务")
                .arg(progress.value("accepted").toInt()).arg(progress.value("total").toInt())}});
    }
    auto control = [this](QPushButton* button) -> QJsonValue {
        if (button->isHidden()) return QJsonValue::Null;
        return widget_state(button);
    };
    const bool visible = !customer_->owner_mode_;
    const bool busy = !customer_->active_reply_.isNull();
    const bool enabled = visible && !customer_->device_token_.isEmpty() && !customer_->service_.isEmpty();
    const auto notice = customer_->status_->text();
    return {{"threads", threads}, {"selectedId", customer_->selected_conversation_},
        {"scope", QString::number(customer_->chat_scope_)},
        {"submission", customer_->submission_.isEmpty() ? QJsonValue(QJsonValue::Null) : QJsonValue(customer_->submission_)},
        {"composer", QJsonObject{{"enabled", enabled}, {"visible", visible}, {"busy", busy}}},
        {"controls", QJsonObject{{"owner", customer_->owner_mode_}, {"refresh", control(customer_->refresh_)},
            {"role", control(customer_->mode_)}, {"older", control(customer_->next_)}}},
        {"notice", notice.isEmpty() ? QJsonValue(QJsonValue::Null)
            : QJsonValue(QJsonObject{{"text", notice}, {"error", customer_->status_error_}})}};
}

QString WebWindow::state() {
    QJsonArray content;
    const bool customer_active = !settings_active_ && pages_->currentWidget() == customer_;
    if (settings_active_) {
        for (auto* field : settings_fields_) content.append(widget_state(field, true));
    } else if (const auto* page = customer_active ? nullptr : pages_->currentWidget()) {
        content = layout_content(page->layout());
        for (qsizetype index = 0; index < content.size(); ++index) {
            if (content.at(index).toObject().value("name") != "pageTitle") continue;
            content.removeAt(index);
            break;
        }
    }

    const auto page_index = settings_active_ ? pages_->count() : pages_->currentIndex();
    QJsonValue dialog_state = QJsonValue::Null;
    if (auto* dialog = active_dialog()) {
        auto contents = layout_state(dialog->layout());
        dialog_state = QJsonObject{{"id", register_widget(dialog)}, {"title", dialog->windowTitle()},
                                  {"content", QJsonArray{contents}}};
    }
    return QString::fromUtf8(QJsonDocument(QJsonObject{
        {"page", page_index}, {"serviceStatus", service_status_->text()},
        {"connectionRoute", network_->route_label()},
        {"setup", setup_state_()},
        {"content", content}, {"settings", settings_active_ ? content : QJsonArray{}},
        {"customer", customer_active ? QJsonValue(customer_state()) : QJsonValue(QJsonValue::Null)},
        {"dialog", dialog_state},
    }).toJson(QJsonDocument::Compact));
}

void WebWindow::dispatch(const QString& json) {
    if (json.size() > 1024 * 1024) return;
    const auto message = QJsonDocument::fromJson(json.toUtf8());
    if (!message.isObject()) return;
    QMetaObject::invokeMethod(this, [this, event = message.object()] { dispatch_event(event); }, Qt::QueuedConnection);
}

void WebWindow::dispatch_event(const QJsonObject& event) {
    const auto type = event.value("type").toString();
    auto* dialog = active_dialog();
    if (type == "customerSend") {
        if (!dialog && !settings_active_ && pages_->currentWidget() == customer_) customer_->send_chat_message(event);
        return;
    }
    if (type == "setupAction") {
        if (dialog || settings_active_ || pages_->currentWidget() != customer_) return;
        const auto action = event.value("action").toString();
        if (action == "settings") settings_active_ = true;
        else setup_action_(action);
        return;
    }
    if (type == "navigate") {
        if (dialog || !integer_between(event.value("page"), 0, pages_->count())) return;
        const auto target = event.value("page").toInt();
        settings_active_ = target == pages_->count();
        if (!settings_active_) navigate_(target);
        return;
    }
    const auto id = event.value("id").toString();
    auto* widget = controls_.value(id).data();
    if (!widget || !widget->isEnabled()) return;
    if (type == "closeDialog") {
        if (widget == dialog) dialog->reject();
        return;
    }
    if (dialog) {
        if (!dialog->isAncestorOf(widget) || !widget->isVisibleTo(dialog)) return;
    } else if (settings_active_) {
        if (!settings_fields_.contains(widget)) return;
    } else {
        auto* page = pages_->currentWidget();
        if (!page || !page->isAncestorOf(widget) || !widget->isVisibleTo(page)) return;
    }
    const auto value = event.value("value");
    if (type == "click" || type == "toggle") {
        if (auto* button = qobject_cast<QAbstractButton*>(widget)) button->click();
    } else if (type == "input" || type == "change" || type == "submit") {
        if (auto* input = qobject_cast<QLineEdit*>(widget)) {
            if (input->isReadOnly()) return;
            if (value.isString()) input->setText(value.toString());
            if (type == "change" || type == "submit") {
                const QPointer<QLineEdit> field(input);
                const QPointer<QDialog> original_dialog(dialog);
                QMetaObject::invokeMethod(input, "editingFinished");
                if (type != "submit" || !field || !field->hasAcceptableInput()) return;
                QMetaObject::invokeMethod(field, "returnPressed");
                if (!original_dialog || original_dialog != active_dialog()) return;
                for (auto* button : original_dialog->findChildren<QPushButton*>()) {
                    if (button->isDefault() && button->isEnabled() && button->isVisibleTo(original_dialog)) {
                        button->click();
                        break;
                    }
                }
            }
        } else if (auto* edit = qobject_cast<QTextEdit*>(widget)) {
            if (!edit->isReadOnly() && value.isString()) edit->setPlainText(value.toString());
        } else if (auto* combo = qobject_cast<QComboBox*>(widget)) {
            if (integer_between(value, 0, combo->count() - 1)) {
                combo->setCurrentIndex(value.toInt());
                QMetaObject::invokeMethod(combo, "activated", value.toInt());
            }
        } else if (auto* check = qobject_cast<QCheckBox*>(widget)) {
            if (value.isBool() && check->isChecked() != value.toBool()) check->click();
        }
    } else if (type == "select") {
        if (auto* tree = qobject_cast<QTreeWidget*>(widget)) {
            if (auto* row = find_tree_row(tree->invisibleRootItem(), {}, event.value("row").toString())) {
                tree->setCurrentItem(row);
            }
        }
    }
}

QDialog* WebWindow::active_dialog() const {
    for (auto it = dialogs_.crbegin(); it != dialogs_.crend(); ++it) {
        if (*it) return it->data();
    }
    return nullptr;
}

bool WebWindow::has_active_dialog() {
    return instance_ && instance_->active_dialog();
}

bool WebWindow::is_active_page(const QWidget* page) {
    if (!instance_) return page->isVisible();
    return !instance_->settings_active_ && instance_->pages_->currentWidget() == page;
}

void WebWindow::open(QDialog& dialog) {
    if (!instance_) {
        dialog.open();
        return;
    }
    dialog.setAttribute(Qt::WA_DontShowOnScreen);
    auto* self = instance_;
    self->dialogs_.append(&dialog);
    connect(&dialog, &QDialog::finished, self, [self, dialog_ptr = QPointer<QDialog>(&dialog)] {
        self->dialogs_.removeAll(dialog_ptr);
    });
    dialog.show();
}

int WebWindow::exec(QDialog& dialog) {
    if (!instance_) return dialog.exec();
    dialog.setAttribute(Qt::WA_DontShowOnScreen);
    // The HTML layer manages modality. Qt must leave the web host interactive
    // while the original action waits for a result.
    dialog.setWindowModality(Qt::NonModal);
    auto* self = instance_;
    self->dialogs_.append(&dialog);
    QEventLoop loop;
    connect(&dialog, &QDialog::finished, &loop, &QEventLoop::quit);
    dialog.show();
    loop.exec(QEventLoop::DialogExec);
    self->dialogs_.removeAll(&dialog);
    return dialog.result();
}

QString WebWindow::text(QWidget* parent, const QString& title, const QString& label,
                        QLineEdit::EchoMode mode, const QString& initial, bool* accepted) {
    if (!instance_) return QInputDialog::getText(parent, title, label, mode, initial, accepted);
    QDialog dialog(parent);
    dialog.setWindowTitle(title);
    QFormLayout layout(&dialog);
    QLineEdit input(initial, &dialog);
    input.setEchoMode(mode);
    QPushButton cancel("取消", &dialog);
    QPushButton confirm("确定", &dialog);
    set_primary(&confirm);
    layout.addRow(label, &input);
    layout.addRow(&cancel, &confirm);
    connect(&input, &QLineEdit::returnPressed, &dialog, &QDialog::accept);
    connect(&confirm, &QPushButton::clicked, &dialog, &QDialog::accept);
    connect(&cancel, &QPushButton::clicked, &dialog, &QDialog::reject);
    const bool ok = exec(dialog) == QDialog::Accepted;
    if (accepted) *accepted = ok;
    return ok ? input.text() : QString{};
}

QString WebWindow::multi_line_text(QWidget* parent, const QString& title, const QString& label,
                                   const QString& initial, bool* accepted) {
    if (!instance_) return QInputDialog::getMultiLineText(parent, title, label, initial, accepted);
    QDialog dialog(parent);
    dialog.setWindowTitle(title);
    QFormLayout layout(&dialog);
    QTextEdit input(&dialog);
    input.setPlainText(initial);
    QPushButton cancel("取消", &dialog);
    QPushButton confirm("确定", &dialog);
    set_primary(&confirm);
    layout.addRow(label, &input);
    layout.addRow(&cancel, &confirm);
    connect(&confirm, &QPushButton::clicked, &dialog, &QDialog::accept);
    connect(&cancel, &QPushButton::clicked, &dialog, &QDialog::reject);
    const bool ok = exec(dialog) == QDialog::Accepted;
    if (accepted) *accepted = ok;
    return ok ? input.toPlainText() : QString{};
}

QMessageBox::StandardButton WebWindow::message(QWidget* parent, const QString& title, const QString& text,
        QMessageBox::Icon icon, QMessageBox::StandardButtons buttons, QMessageBox::StandardButton default_button) {
    QDialog dialog(parent);
    dialog.setWindowTitle(title);
    QVBoxLayout layout(&dialog);
    QLabel label(text, &dialog);
    if (icon == QMessageBox::Warning) label.setStyleSheet("color: #825b12;");
    layout.addWidget(&label);
    auto* actions = new QHBoxLayout;
    layout.addLayout(actions);
    const QList<QPair<QMessageBox::StandardButton, QString>> choices{
        {QMessageBox::Cancel, "取消"},
        {QMessageBox::No, "否"},
        {QMessageBox::Yes, "是"},
        {QMessageBox::Ok, "确定"},
    };
    for (const auto& [choice, name] : choices) {
        if (!buttons.testFlag(choice)) continue;
        auto* button = new QPushButton(name, &dialog);
        if (choice == default_button) set_primary(button);
        actions->addWidget(button);
        connect(button, &QPushButton::clicked, &dialog, [&dialog, choice] { dialog.done(choice); });
    }
    const auto result = exec(dialog);
    if (result == QDialog::Rejected) {
        if (buttons.testFlag(QMessageBox::Cancel)) return QMessageBox::Cancel;
        if (buttons.testFlag(QMessageBox::No)) return QMessageBox::No;
        return default_button;
    }
    return static_cast<QMessageBox::StandardButton>(result);
}

QMessageBox::StandardButton WebWindow::question(QWidget* parent, const QString& title, const QString& message,
        QMessageBox::StandardButtons buttons, QMessageBox::StandardButton default_button) {
    if (!instance_) return QMessageBox::question(parent, title, message, buttons, default_button);
    return instance_->message(parent, title, message, QMessageBox::Question, buttons, default_button);
}

void WebWindow::information(QWidget* parent, const QString& title, const QString& message) {
    if (!instance_) {
        QMessageBox::information(parent, title, message);
        return;
    }
    instance_->message(parent, title, message, QMessageBox::Information, QMessageBox::Ok, QMessageBox::Ok);
}

void WebWindow::warning(QWidget* parent, const QString& title, const QString& message) {
    if (!instance_) {
        QMessageBox::warning(parent, title, message);
        return;
    }
    instance_->message(parent, title, message, QMessageBox::Warning, QMessageBox::Ok, QMessageBox::Ok);
}
