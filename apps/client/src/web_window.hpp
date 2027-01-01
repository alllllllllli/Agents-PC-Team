#pragma once

#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QLineEdit>
#include <QList>
#include <QMessageBox>
#include <QObject>
#include <QPointer>

#include <functional>

class QDialog;
class CustomerPage;
class CoordinationNetwork;
class QLabel;
class QLayout;
class QStackedWidget;
class QWidget;

// Projects the existing client controls into the bundled HTML view. The Qt
// controls keep their signal handlers and state, but stay off screen.
class WebWindow final : public QObject {
    Q_OBJECT

public:
    WebWindow(QStackedWidget* pages, CustomerPage* customer, CoordinationNetwork* network, QLabel* service_status,
              std::function<void(int)> navigate,
              std::function<QJsonObject()> setup_state, std::function<void(const QString&)> setup_action,
              QList<QWidget*> settings_fields, QObject* parent = nullptr);
    ~WebWindow() override;

    Q_INVOKABLE QString state();
    Q_INVOKABLE void dispatch(const QString& json);

    static int exec(QDialog& dialog);
    static void open(QDialog& dialog);
    static bool has_active_dialog();
    static bool is_active_page(const QWidget* page);

    static QString text(QWidget* parent, const QString& title, const QString& label,
                        QLineEdit::EchoMode mode, const QString& initial, bool* accepted);
    static QString multi_line_text(QWidget* parent, const QString& title, const QString& label,
                                   const QString& initial, bool* accepted);
    static QMessageBox::StandardButton question(QWidget* parent, const QString& title,
        const QString& message, QMessageBox::StandardButtons buttons, QMessageBox::StandardButton default_button);
    static void information(QWidget* parent, const QString& title, const QString& message);
    static void warning(QWidget* parent, const QString& title, const QString& message);

private:
    QJsonObject customer_state();
    QJsonObject widget_state(QWidget* widget, bool include_hidden = false);
    QJsonArray layout_content(QLayout* layout);
    QJsonObject layout_state(QLayout* layout);
    QString register_widget(QWidget* widget);
    QDialog* active_dialog() const;
    void dispatch_event(const QJsonObject& event);
    QMessageBox::StandardButton message(QWidget* parent, const QString& title, const QString& message,
        QMessageBox::Icon icon, QMessageBox::StandardButtons buttons, QMessageBox::StandardButton default_button);

    static WebWindow* instance_;

    QStackedWidget* pages_;
    CustomerPage* customer_;
    CoordinationNetwork* network_;
    QLabel* service_status_;
    std::function<void(int)> navigate_;
    std::function<QJsonObject()> setup_state_;
    std::function<void(const QString&)> setup_action_;
    QList<QWidget*> settings_fields_;
    QList<QPointer<QDialog>> dialogs_;
    QHash<QString, QPointer<QWidget>> controls_;
    qsizetype next_id_ = 1;
    bool settings_active_ = false;
};
