#pragma once

#include <QNetworkAccessManager>
#include <QPointer>
#include <QTimer>
#include <QUrl>

class QNetworkReply;

class CoordinationNetwork final : public QNetworkAccessManager {
public:
    explicit CoordinationNetwork(QObject* parent);

    void configure(const QUrl& origin, const QByteArray& device_token, const QByteArray& owner_token);
    QString route_label() const;

protected:
    QNetworkReply* createRequest(Operation operation, const QNetworkRequest& request, QIODevice* data) override;

private:
    void discover();
    void probe(const QUrl& candidate, const QString& instance);

    QNetworkAccessManager probes_;
    QTimer timer_;
    QUrl origin_;
    QUrl local_;
    QByteArray token_;
    QByteArray token_header_;
    QString local_instance_;
    QPointer<QNetworkReply> discovery_;
    quint64 configuration_{};
    quint64 probe_round_{};
};
