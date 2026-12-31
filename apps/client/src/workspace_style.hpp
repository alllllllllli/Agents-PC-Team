#pragma once

#include "workspace_content_style.hpp"

inline QString workspace_style_sheet() {
    return QStringLiteral(R"(
        QWidget { color: #222730; selection-background-color: #dbe4ff; selection-color: #17284c; }
        QMainWindow, QWidget#workspaceRoot, QFrame#page, QDialog { background: #fbfcfe; }
        QFrame#navigation, QFrame#mobileNavigation { background: #f2f4f8; }
        QFrame#navigation { border-right: 1px solid #dfe3eb; }
        QFrame#mobileNavigation {
            border-bottom: 1px solid #dfe3eb;
            padding: 4px 6px;
        }
        QLabel#workspaceBrand { color: #172033; font-size: 19px; font-weight: 700; }
        QLabel#pageTitle { color: #172033; font-size: 25px; font-weight: 700; }
        QLabel#cardTitle { color: #252c3b; font-size: 15px; font-weight: 600; }
        QLabel#muted { color: #555f72; }
        QFrame#taskCard {
            background: #ffffff;
            border: 1px solid #e0e4ec;
            border-radius: 8px;
        }
        QPushButton, QToolButton, QComboBox {
            background: #ffffff;
            border: 1px solid #d5dbe6;
            border-radius: 6px;
            padding: 6px 10px;
        }
        QPushButton:hover:enabled, QToolButton:hover:enabled, QComboBox:hover:enabled {
            background: #f1f4fa;
            border-color: #aeb9cb;
        }
        QPushButton:pressed:enabled, QToolButton:pressed:enabled { background: #e4e9f3; }
        QPushButton:disabled, QToolButton:disabled, QComboBox:disabled {
            background: #eef0f4;
            border-color: #e1e4ea;
            color: #667085;
        }
        QPushButton[primaryAction="true"]:enabled {
            background: #2c4075;
            border-color: #2c4075;
            color: #ffffff;
            font-weight: 600;
        }
        QPushButton[primaryAction="true"]:hover:enabled {
            background: #354f90;
        }
        QPushButton[primaryAction="true"]:pressed:enabled {
            background: #20315d;
        }
        QPushButton#navButton, QPushButton#mobileNavButton {
            background: transparent;
            border-color: transparent;
            color: #3d485d;
        }
        QPushButton#navButton { text-align: left; padding-left: 13px; }
        QPushButton#mobileNavButton { padding-left: 4px; padding-right: 4px; }
        QPushButton#navButton:hover, QPushButton#mobileNavButton:hover { background: #e8edf5; }
        QPushButton#navButton:pressed, QPushButton#mobileNavButton:pressed { background: #dce5f3; }
        QPushButton#navButton:checked, QPushButton#mobileNavButton:checked {
            background: #e0e8fa;
            color: #253c76;
            font-weight: 600;
        }
        QLineEdit, QTextEdit, QPlainTextEdit, QTreeView, QListView {
            background: #ffffff;
            border: 1px solid #d5dbe6;
            border-radius: 6px;
        }
        QLineEdit, QTextEdit, QPlainTextEdit { padding: 6px 8px; }
        QLineEdit { placeholder-text-color: #616c81; }
        QTreeWidget::item { min-height: 28px; }
        QTreeWidget::item:hover { background: #f0f3f9; }
        QTreeWidget::item:selected { background: #dbe4ff; color: #17284c; }
        QPushButton:focus, QToolButton:focus, QPushButton#navButton:focus, QPushButton#mobileNavButton:focus,
        QPushButton[primaryAction="true"]:focus:enabled,
        QLineEdit:focus, QTextEdit:focus, QComboBox:focus, QTreeView:focus, QListView:focus {
            border-color: #5673b0;
        }
        QMenu {
            background: #ffffff;
            border: 1px solid #d5dbe6;
            padding: 4px;
        }
        QMenu::item { padding: 8px 16px 8px 28px; border-radius: 4px; }
        QMenu::item:selected { background: #e0e8fa; color: #253c76; }
    )") + workspace_content_style_sheet();
}
