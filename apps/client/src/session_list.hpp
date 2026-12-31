#pragma once

#include "session_index_sync.hpp"

#include <QWidget>

#include <variant>

class QLabel;
class QPushButton;
class QScrollArea;

class SessionList final : public QWidget {
public:
    explicit SessionList(QWidget* parent);

    using Records = std::variant<QVector<LocalSessionSummary>, QVector<RemoteSessionIndexRecord>>;
    void set_records(Records records, bool preserve_position = false);
    bool showing_remote_records() const {
        return std::holds_alternative<QVector<RemoteSessionIndexRecord>>(records_);
    }

private:
    void show_page(qsizetype page);

    Records records_;
    qsizetype page_{};
    QScrollArea* scroll_{};
    QWidget* pager_{};
    QPushButton* previous_{};
    QPushButton* next_{};
    QLabel* position_{};
};
