#pragma once

#include <QByteArray>
#include <QFrame>
#include <QJsonObject>
#include <QPointer>
#include <QUrl>

#include <functional>

class QBoxLayout;
class QLabel;
class QNetworkAccessManager;
class QNetworkReply;
class QPushButton;
class QVBoxLayout;

class CustomerPage final : public QFrame {
public:
    using DispatchRequest = std::function<void(const QString& request_id, const QString& message,
                                               const QString& latest_clarification_id)>;
    CustomerPage(QNetworkAccessManager& network, DispatchRequest dispatch, QWidget* parent = nullptr);

    void set_connection(const QUrl& service, const QString& account,
                        const QByteArray& device_token, const QByteArray& owner_token);
    void set_compact(bool compact);
    void refresh();
    void set_status(const QString& message, bool error = false);

private:
    void read_requests(bool append, const QString& success_message = {});
    QWidget* request_card(const QJsonObject& request);
    void submit_request();
    void ask_clarification(const QString& request_id, const QString& latest_clarification_id);
    void answer_clarification(const QString& request_id, const QString& clarification_id);
    void link_request(const QString& request_id);
    void relay_result(const QString& request_id);
    void send_request(const QString& path, QJsonObject body, const QString& success_message,
                      const QString& pending_key = {});
    void clear_requests();
    void update_controls();

    QNetworkAccessManager& network_;
    DispatchRequest dispatch_;
    QUrl service_;
    QString account_;
    QByteArray device_token_;
    QByteArray owner_token_;
    QPointer<QNetworkReply> active_reply_;
    qint64 cursor_{};
    bool owner_mode_{};
    QLabel* status_{};
    QPushButton* submit_{};
    QPushButton* refresh_{};
    QPushButton* mode_{};
    QPushButton* next_{};
    QBoxLayout* actions_{};
    QVBoxLayout* requests_{};
};
