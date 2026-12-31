#include "session_list.hpp"

#include <QDateTime>
#include <QFrame>
#include <QHBoxLayout>
#include <QLabel>
#include <QPushButton>
#include <QScrollArea>
#include <QScrollBar>
#include <QVariant>
#include <QVBoxLayout>
#ifdef Q_OS_WIN
#include <QDesktopServices>
#include <QMessageBox>
#endif

#include <algorithm>
#include <utility>

namespace {

constexpr qsizetype page_size = 50;

QFrame* make_card(const QString& id, const QString& source, const QString& detail, qint64 updated_at) {
    auto* card = new QFrame;
    card->setObjectName("taskCard");
    card->setProperty("uiRole", QStringLiteral("sessionCard"));
    auto* layout = new QVBoxLayout(card);
    layout->setContentsMargins(14, 10, 14, 10);
    layout->setSpacing(4);
    auto* title = new QLabel(id, card);
    title->setTextFormat(Qt::PlainText);
    title->setObjectName("cardTitle");
    title->setTextInteractionFlags(Qt::TextSelectableByMouse);
    title->setWordWrap(true);
    const auto timestamp = QDateTime::fromMSecsSinceEpoch(updated_at).toLocalTime().toString("yyyy-MM-dd HH:mm");
    auto* metadata = new QLabel(QString("%1 · %2 · %3").arg(source, detail, timestamp), card);
    metadata->setTextFormat(Qt::PlainText);
    metadata->setObjectName("muted");
    metadata->setProperty("uiRole", QStringLiteral("sessionMetadata"));
    metadata->setWordWrap(true);
    layout->addWidget(title);
    layout->addWidget(metadata);
    return card;
}

QFrame* session_card(const RemoteSessionIndexRecord& record) {
    return make_card(record.source_session_id, record.source, "设备 " + record.device_id, record.source_updated_at);
}

QFrame* session_card(const LocalSessionSummary& session) {
    auto* card = make_card(session.session_id, session.source, session.status, session.updated_at);
#ifdef Q_OS_WIN
    auto* layout = static_cast<QVBoxLayout*>(card->layout());
    const auto resume_id = local_codex_resume_id(session);
    if (!resume_id.isEmpty()) {
        auto* open = new QPushButton("在 Codex 中打开…", card);
        QObject::connect(open, &QPushButton::clicked, card, [card, resume_id] {
            const auto error = start_local_codex_session(resume_id);
            if (!error.isEmpty()) QMessageBox::warning(card, "打开会话", error);
        });
        layout->addWidget(open, 0, Qt::AlignLeft);
    } else if (const auto url = local_desktop_session_url(session); url.isValid()) {
        const auto source = session.source;
        auto* open = new QPushButton(QString("在 %1 中打开…").arg(source), card);
        QObject::connect(open, &QPushButton::clicked, card, [card, url, source] {
            if (!QDesktopServices::openUrl(url)) {
                QMessageBox::warning(card, "打开会话",
                    QString("无法打开 %1 桌面版。请检查安装。").arg(source));
            }
        });
        layout->addWidget(open, 0, Qt::AlignLeft);
    }
#endif
    return card;
}

}  // namespace

SessionList::SessionList(QWidget* parent) : QWidget(parent) {
    auto* layout = new QVBoxLayout(this);
    layout->setContentsMargins(0, 0, 0, 0);
    pager_ = new QWidget(this);
    pager_->setProperty("uiRole", QStringLiteral("sessionPager"));
    auto* controls = new QHBoxLayout(pager_);
    controls->setContentsMargins(0, 0, 0, 0);
    previous_ = new QPushButton("上一页", pager_);
    next_ = new QPushButton("下一页", pager_);
    position_ = new QLabel(pager_);
    position_->setAlignment(Qt::AlignCenter);
    controls->addWidget(previous_);
    controls->addWidget(position_, 1);
    controls->addWidget(next_);
    connect(previous_, &QPushButton::clicked, this, [this] { show_page(page_ - 1); });
    connect(next_, &QPushButton::clicked, this, [this] { show_page(page_ + 1); });
    pager_->hide();
    layout->addWidget(pager_);

    scroll_ = new QScrollArea(this);
    scroll_->setWidgetResizable(true);
    scroll_->setFrameShape(QFrame::NoFrame);
    layout->addWidget(scroll_, 1);
}

void SessionList::set_records(Records records, bool preserve_position) {
    const bool keep_position = preserve_position && records.index() == records_.index();
    if (keep_position && records == records_) return;
    const auto scroll_position = scroll_->verticalScrollBar()->value();
    records_ = std::move(records);
    show_page(keep_position ? page_ : 0);
    if (keep_position) scroll_->verticalScrollBar()->setValue(scroll_position);
}

void SessionList::show_page(qsizetype page) {
    const auto count = std::visit([](const auto& rows) { return rows.size(); }, records_);
    const auto pages = std::max<qsizetype>(1, (count + page_size - 1) / page_size);
    page_ = std::clamp<qsizetype>(page, 0, pages - 1);
    position_->setText(QString("%1 / %2").arg(page_ + 1).arg(pages));
    previous_->setEnabled(page_ > 0);
    next_->setEnabled(page_ + 1 < pages);
    pager_->setVisible(pages > 1);

    auto* content = new QWidget;
    auto* cards = new QVBoxLayout(content);
    cards->setSpacing(8);
    const auto first = page_ * page_size;
    const auto end = std::min(first + page_size, count);
    std::visit([&](const auto& rows) {
        for (auto i = first; i < end; ++i) cards->addWidget(session_card(rows.at(i)));
    }, records_);
    cards->addStretch();
    scroll_->setWidget(content);
}
