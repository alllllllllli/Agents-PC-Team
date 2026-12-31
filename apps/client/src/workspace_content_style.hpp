#pragma once

#include <QString>

inline QString workspace_content_style_sheet() {
    return QStringLiteral(R"(
        QFrame#taskCard[uiRole="sessionCard"] {
            border-radius: 5px;
        }
        QLabel#muted[uiRole="sessionMetadata"] {
            font-size: 12px;
        }
        QWidget[uiRole="sessionPager"] {
            border-bottom: 1px solid rgba(104, 112, 126, 45);
            padding-bottom: 6px;
        }
        QLabel#cardTitle[requestState="needs_clarification"] {
            color: #82570d;
        }
        QLabel#cardTitle[requestState="completed"] {
            color: #176549;
        }
        QPushButton[dangerAction="true"]:enabled {
            color: #a02935;
        }
        QPushButton[dangerAction="true"]:hover:enabled {
            background: #fff1f2;
            border-color: #e8b8bd;
        }
        QPushButton[dangerAction="true"]:pressed:enabled {
            background: #fce2e5;
        }
    )");
}
