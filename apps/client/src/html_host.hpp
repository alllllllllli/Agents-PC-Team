#pragma once

#include <QWidget>

class WebWindow;

QWidget* create_html_host(WebWindow& bridge, QWidget* parent);
