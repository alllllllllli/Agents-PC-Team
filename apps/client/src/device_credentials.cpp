#include "device_credentials.hpp"

#if defined(Q_OS_WIN) || defined(Q_OS_ANDROID)
#include <QCryptographicHash>
#include <QJsonDocument>
#include <QJsonObject>

namespace {
QString endpoint_key(const QUrl& endpoint) {
    return QString::fromLatin1(QCryptographicHash::hash(endpoint.toEncoded(), QCryptographicHash::Sha256).toHex());
}

QByteArray encode_credentials(const PairedDeviceCredentials& credentials) {
    const QJsonObject value{{"account_id", credentials.account_id}, {"device_id", credentials.device_id},
                            {"token", credentials.token}};
    return QJsonDocument(value).toJson(QJsonDocument::Compact);
}

std::optional<PairedDeviceCredentials> decode_credentials(const QByteArray& data) {
    const auto value = QJsonDocument::fromJson(data).object();
    PairedDeviceCredentials credentials{value.value("account_id").toString(), value.value("device_id").toString(),
                                        value.value("token").toString()};
    if (credentials.account_id.isEmpty() || credentials.device_id.isEmpty() || credentials.token.isEmpty()) {
        return std::nullopt;
    }
    return credentials;
}
}
#endif

#if defined(Q_OS_WIN)
#include <qt_windows.h>
#include <wincred.h>

#include <memory>

namespace {
QString credential_target(const QUrl& endpoint) {
    return QStringLiteral("Agents-PC Team device/") + endpoint_key(endpoint);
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
    return decode_credentials(data);
}

bool save_paired_device(const QUrl& endpoint, const PairedDeviceCredentials& credentials) {
    if (endpoint.isEmpty()) return false;

    auto target = credential_target(endpoint).toStdWString();
    auto data = encode_credentials(credentials);
    if (data.size() > CRED_MAX_CREDENTIAL_BLOB_SIZE) return false;

    CREDENTIALW credential{};
    credential.Type = CRED_TYPE_GENERIC;
    credential.TargetName = target.data();
    credential.CredentialBlob = reinterpret_cast<LPBYTE>(data.data());
    credential.CredentialBlobSize = static_cast<DWORD>(data.size());
    credential.Persist = CRED_PERSIST_LOCAL_MACHINE;
    return CredWriteW(&credential, 0) != FALSE;
}

bool forget_paired_device(const QUrl& endpoint) {
    if (endpoint.isEmpty()) return false;
    const auto target = credential_target(endpoint).toStdWString();
    return CredDeleteW(target.c_str(), CRED_TYPE_GENERIC, 0) != FALSE || GetLastError() == ERROR_NOT_FOUND;
}
#elif defined(Q_OS_ANDROID)
#include <QCoreApplication>
#include <QJniObject>

namespace {
constexpr char storage_class[] = "team/agentspc/DeviceCredentials";
}

std::optional<PairedDeviceCredentials> read_paired_device(const QUrl& endpoint) {
    if (endpoint.isEmpty()) return std::nullopt;

    const QJniObject context = QNativeInterface::QAndroidApplication::context();
    const auto key = QJniObject::fromString(endpoint_key(endpoint));
    const auto data = QJniObject::callStaticObjectMethod(storage_class, "read",
        "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;",
        context.object(), key.object<jstring>());
    return data.isValid() ? decode_credentials(data.toString().toUtf8()) : std::nullopt;
}

bool save_paired_device(const QUrl& endpoint, const PairedDeviceCredentials& credentials) {
    if (endpoint.isEmpty()) return false;

    const QJniObject context = QNativeInterface::QAndroidApplication::context();
    const auto key = QJniObject::fromString(endpoint_key(endpoint));
    const auto data = QJniObject::fromString(QString::fromUtf8(encode_credentials(credentials)));
    return QJniObject::callStaticMethod<jboolean>(storage_class, "save",
        "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;)Z",
        context.object(), key.object<jstring>(), data.object<jstring>());
}

bool forget_paired_device(const QUrl& endpoint) {
    if (endpoint.isEmpty()) return false;
    const QJniObject context = QNativeInterface::QAndroidApplication::context();
    const auto key = QJniObject::fromString(endpoint_key(endpoint));
    return QJniObject::callStaticMethod<jboolean>(storage_class, "forget",
        "(Landroid/content/Context;Ljava/lang/String;)Z", context.object(), key.object<jstring>());
}
#else
std::optional<PairedDeviceCredentials> read_paired_device(const QUrl&) {
    return std::nullopt;
}

bool save_paired_device(const QUrl&, const PairedDeviceCredentials&) {
    return false;
}

bool forget_paired_device(const QUrl&) {
    return true;
}
#endif
