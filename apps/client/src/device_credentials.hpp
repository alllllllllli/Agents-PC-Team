#pragma once

#include <QString>
#include <QUrl>

#include <optional>

struct PairedDeviceCredentials {
    QString account_id;
    QString device_id;
    QString token;
};

std::optional<PairedDeviceCredentials> read_paired_device(const QUrl& endpoint);
bool save_paired_device(const QUrl& endpoint, const PairedDeviceCredentials& credentials);
bool forget_paired_device(const QUrl& endpoint);
