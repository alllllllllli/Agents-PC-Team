#include "coordination_network.hpp"

#include <QHostAddress>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkInterface>
#include <QNetworkProxy>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QSslConfiguration>
#include <QSslSocket>

#include <utility>

namespace {

constexpr int discovery_interval = 12000;
constexpr int probe_timeout = 1800;

QUrl origin_of(QUrl url) {
    url.setPath({});
    url.setQuery(QString{});
    url.setFragment({});
    return url;
}

bool private_address(const QHostAddress& address) {
    if (address.protocol() == QAbstractSocket::IPv6Protocol) {
        return address.isInSubnet(QHostAddress("fc00::"), 7);
    }
    return address.protocol() == QAbstractSocket::IPv4Protocol
        && (address.isInSubnet(QHostAddress("10.0.0.0"), 8)
            || address.isInSubnet(QHostAddress("172.16.0.0"), 12)
            || address.isInSubnet(QHostAddress("192.168.0.0"), 16)
            || address.isInSubnet(QHostAddress("100.64.0.0"), 10));
}

bool on_link(const QHostAddress& address) {
    if (!private_address(address)) return false;
    for (const auto& interface : QNetworkInterface::allInterfaces()) {
        if (!interface.flags().testFlag(QNetworkInterface::IsUp)) continue;
        for (const auto& entry : interface.addressEntries()) {
            if (entry.ip().protocol() == address.protocol() && entry.prefixLength() > 0
                && address.isInSubnet(entry.ip(), entry.prefixLength())) return true;
        }
    }
    return false;
}

bool connected(QNetworkReply* reply) {
    return reply->error() == QNetworkReply::NoError
        && reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt() == 200;
}

QJsonObject network_response(QNetworkReply* reply) {
    if (!connected(reply) || reply->bytesAvailable() > 32 * 1024) return {};
    return QJsonDocument::fromJson(reply->readAll()).object();
}

void configure_tls(QNetworkRequest& request) {
    auto tls = request.sslConfiguration();
    tls.setProtocol(QSsl::TlsV1_2OrLater);
    tls.setPeerVerifyMode(QSslSocket::VerifyPeer);
    request.setSslConfiguration(tls);
}

QNetworkRequest network_probe(QUrl url, const QString& path) {
    url.setPath(path);
    QNetworkRequest request(url);
    request.setTransferTimeout(probe_timeout);
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    request.setRawHeader("Accept", "application/json");
    request.setRawHeader("Cache-Control", "no-store");
    return request;
}

QNetworkRequest direct_request(QNetworkRequest request, const QUrl& candidate, const QUrl& origin) {
    auto url = request.url();
    url.setHost(candidate.host());
    url.setPort(candidate.port());
    request.setUrl(url);
    request.setPeerVerifyName(origin.host());
    request.setRawHeader("Host", origin.authority(QUrl::FullyEncoded).toLatin1());
    configure_tls(request);
    request.setAttribute(QNetworkRequest::Http2AllowedAttribute, false);
    return request;
}

}  // namespace

CoordinationNetwork::CoordinationNetwork(QObject* parent) : QNetworkAccessManager(parent) {
    probes_.setProxy(QNetworkProxy::NoProxy);
    timer_.setInterval(discovery_interval);
    connect(&timer_, &QTimer::timeout, this, [this] { discover(); });
}

void CoordinationNetwork::configure(const QUrl& origin, const QByteArray& device_token, const QByteArray& owner_token) {
    const auto header = device_token.isEmpty() ? QByteArray("x-team-token") : QByteArray("x-team-device-token");
    const auto& token = device_token.isEmpty() ? owner_token : device_token;
    if (origin == origin_ && token == token_ && header == token_header_) return;
    ++configuration_;
    ++probe_round_;
    origin_ = origin;
    local_.clear();
    local_instance_.clear();
    token_ = token;
    token_header_ = header;
    clearConnectionCache();
    probes_.clearConnectionCache();
    if (discovery_) discovery_->abort();
    if (origin_.scheme() == "https" && !token_.isEmpty()) {
        timer_.start();
        const auto version = configuration_;
        QTimer::singleShot(400, this, [this, version] {
            if (version == configuration_) discover();
        });
    } else {
        timer_.stop();
    }
}

QString CoordinationNetwork::route_label() const {
    const QHostAddress address(origin_.host());
    if (origin_.isEmpty()) return {};
    if (!local_.isEmpty()) return "lan";
    if (origin_.host() == "localhost" || address.isLoopback()) return "local";
    if (on_link(address)) return "lan";
    return "public";
}

void CoordinationNetwork::discover() {
    if (discovery_ || origin_.scheme() != "https" || token_.isEmpty()) return;
    const auto version = configuration_;
    ++probe_round_;
    if (!local_.isEmpty() && on_link(QHostAddress(local_.host()))) {
        probe(local_, local_instance_);
        return;
    }
    local_.clear();
    auto request = network_probe(origin_, "/network/local");
    configure_tls(request);
    request.setRawHeader(token_header_, token_);
    auto* reply = get(request);
    discovery_ = reply;
    connect(reply, &QNetworkReply::finished, this, [this, reply, version] {
        if (discovery_ == reply) discovery_.clear();
        const auto data = network_response(reply);
        reply->deleteLater();
        if (version != configuration_) return;
        const auto instance = data.value("instance").toString();
        QList<QUrl> candidates;
        if (data.value("ok").toBool() && !instance.isEmpty()) {
            for (const auto& entry : data.value("candidates").toArray()) {
                const auto item = entry.toObject();
                const QHostAddress address(item.value("address").toString());
                const auto port = item.value("port").toInt();
                if (port < 1 || port > 65535 || !on_link(address)) continue;
                auto candidate = origin_;
                candidate.setHost(address.toString());
                candidate.setPort(port);
                if (!candidates.contains(candidate)) candidates.append(candidate);
                if (candidates.size() == 8) break;
            }
        }
        for (const auto& candidate : std::as_const(candidates)) probe(candidate, instance);
    });
}

void CoordinationNetwork::probe(const QUrl& candidate, const QString& instance) {
    const auto round = probe_round_;
    auto request = direct_request(network_probe(origin_, "/health"), candidate, origin_);
    auto* reply = probes_.get(request);
    connect(reply, &QNetworkReply::finished, this, [this, candidate, instance, reply, round] {
        const auto data = network_response(reply);
        reply->deleteLater();
        if (round != probe_round_) return;
        if (!instance.isEmpty() && data.value("lan_instance").toString() == instance) {
            if (local_.isEmpty() || local_ == candidate) {
                local_ = candidate;
                local_instance_ = instance;
            }
        } else if (local_ == candidate) {
            local_.clear();
            discover();
        }
    });
}

QNetworkReply* CoordinationNetwork::createRequest(Operation operation, const QNetworkRequest& request, QIODevice* data) {
    auto secured = request;
    if (secured.url().scheme() == "https") configure_tls(secured);
    if ((operation != GetOperation && operation != PostOperation)
        || local_.isEmpty() || origin_of(request.url()) != origin_) {
        return QNetworkAccessManager::createRequest(operation, secured, data);
    }
    if (!on_link(QHostAddress(local_.host()))) {
        local_.clear();
        return QNetworkAccessManager::createRequest(operation, secured, data);
    }
    const auto candidate = local_;
    const auto version = configuration_;
    const auto routed = direct_request(secured, candidate, origin_);
    auto* reply = operation == GetOperation ? probes_.get(routed) : probes_.post(routed, data);
    if (data && data->parent() == this) data->setParent(reply);
    connect(reply, &QNetworkReply::finished, this, [this, reply, candidate, version] {
        if (version != configuration_ || local_ != candidate) return;
        if (reply->error() != QNetworkReply::NoError
            && !reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).isValid()) {
            local_.clear();
            ++probe_round_;
        }
    });
    return reply;
}
