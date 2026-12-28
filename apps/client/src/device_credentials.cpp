#include "device_credentials.hpp"

#if defined(Q_OS_WIN)
#include <QCryptographicHash>
#include <QJsonDocument>
#include <QJsonObject>

#include <qt_windows.h>
#include <wincred.h>

#include <memory>

namespace {
QString credential_target(const QUrl& endpoint) {
    return QStringLiteral("Agents-PC Team device/")
        + QString::fromLatin1(QCryptographicHash::hash(endpoint.toEncoded(), QCryptographicHash::Sha256).toHex());
}
}

std::optional<PairedDeviceCredentials> read_paired_device(const QUrl& endpoint) {
    if (endpoint.isEmpty()) return std::nullopt;

    const auto target = credential_target(endpoint).toStdWString();
    PCREDENTIALW credential = nullptr;
    if (!CredReadW(target.c_str(), CRED_TYPE_GENERIC, 0, &credential)) return std::nullopt;
    const std::unique_ptr<CREDENTIALW, decltype(&CredFree)> stored(credential, &CredFree);
    if (!stored->CredentialBlob || stored->CredentialBlobSize == 0) return std::nullopt;
    const auto data = QByteArray::fromRawData(reinterpret_cast<const char*>(stored->CredentialBlob),
                                             stored->CredentialBlobSize);
    const auto value = QJsonDocument::fromJson(data).object();
    PairedDeviceCredentials credentials{value.value("account_id").toString(), value.value("device_id").toString(),
                                        value.value("token").toString()};
    if (credentials.account_id.isEmpty() || credentials.device_id.isEmpty() || credentials.token.isEmpty()) {
        return std::nullopt;
    }
    return credentials;
}

bool save_paired_device(const QUrl& endpoint, const PairedDeviceCredentials& credentials) {
    if (endpoint.isEmpty()) return false;

    auto target = credential_target(endpoint).toStdWString();
    const QJsonObject value{{"account_id", credentials.account_id}, {"device_id", credentials.device_id},
                            {"token", credentials.token}};
    auto data = QJsonDocument(value).toJson(QJsonDocument::Compact);
    if (data.size() > CRED_MAX_CREDENTIAL_BLOB_SIZE) return false;

    CREDENTIALW credential{};
    credential.Type = CRED_TYPE_GENERIC;
    credential.TargetName = target.data();
    credential.CredentialBlob = reinterpret_cast<LPBYTE>(data.data());
    credential.CredentialBlobSize = static_cast<DWORD>(data.size());
    credential.Persist = CRED_PERSIST_LOCAL_MACHINE;
    return CredWriteW(&credential, 0) != FALSE;
}
#else
std::optional<PairedDeviceCredentials> read_paired_device(const QUrl&) {
    return std::nullopt;
}

bool save_paired_device(const QUrl&, const PairedDeviceCredentials&) {
    return false;
}
#endif
