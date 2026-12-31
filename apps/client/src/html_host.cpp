#include "html_host.hpp"

#include "web_window.hpp"

#include <QFile>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLabel>
#include <QPointer>
#include <QResizeEvent>
#include <QTimer>
#include <QVBoxLayout>

#ifdef Q_OS_WIN
#include <string_view>

#include <QStandardPaths>
#include <qt_windows.h>
#include <WebView2.h>
#include <shlwapi.h>
#include <wrl.h>
#elif defined(Q_OS_ANDROID)
#include <QCoreApplication>
#include <QJniObject>
#endif

namespace {

QByteArray web_asset(const char* path) {
    QFile resource(QStringLiteral(":/html/") + QString::fromLatin1(path));
    return resource.open(QIODevice::ReadOnly) ? resource.readAll() : QByteArray{};
}

bool is_state_request(const QString& message) {
    return message == QStringLiteral(R"({"type":"getState"})");
}

#ifdef Q_OS_WIN

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;

constexpr auto origin = L"https://app.agents-pc-team.invalid/";
constexpr auto document_url = L"https://app.agents-pc-team.invalid/index.html";
constexpr auto document_headers =
    L"Content-Type: text/html; charset=utf-8\r\n"
    L"X-Content-Type-Options: nosniff\r\n"
    L"Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    L"img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

class WindowsHtmlHost final : public QWidget {
public:
    WindowsHtmlHost(WebWindow& bridge, QWidget* parent) : QWidget(parent), bridge_(bridge) {
        setAttribute(Qt::WA_NativeWindow);
        auto* layout = new QVBoxLayout(this);
        status_ = new QLabel(QStringLiteral("正在加载 Agents-PC Team…"), this);
        status_->setAlignment(Qt::AlignCenter);
        status_->setWordWrap(true);
        layout->addWidget(status_);
        QTimer::singleShot(0, this, [this] { initialize(); });
    }

    ~WindowsHtmlHost() override {
        if (controller_) controller_->Close();
        view_.Reset();
        controller_.Reset();
        environment_.Reset();
        if (initialized_com_) CoUninitialize();
    }

protected:
    void resizeEvent(QResizeEvent* event) override {
        QWidget::resizeEvent(event);
        update_bounds();
    }

private:
    void fail() {
        if (controller_) controller_->put_IsVisible(FALSE);
        status_->setText(QStringLiteral("无法启动界面。请安装或修复 Microsoft Edge WebView2 Runtime 后重试。"));
        status_->show();
    }

    void initialize() {
        const auto com_result = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
        if (FAILED(com_result)) return fail();
        initialized_com_ = true;
        const auto profile_path = (QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation)
                                   + QStringLiteral("/webview")).toStdWString();
        const QPointer<WindowsHtmlHost> self(this);
        const auto handler = Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
            [self](HRESULT result, ICoreWebView2Environment* environment) -> HRESULT {
                if (!self) return S_OK;
                if (FAILED(result) || !environment) self->fail();
                else self->create_controller(environment);
                return S_OK;
            });
        if (FAILED(CreateCoreWebView2EnvironmentWithOptions(nullptr, profile_path.c_str(), nullptr, handler.Get()))) fail();
    }

    void create_controller(ICoreWebView2Environment* environment) {
        environment_ = environment;
        const QPointer<WindowsHtmlHost> self(this);
        const auto handler = Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
            [self](HRESULT result, ICoreWebView2Controller* controller) -> HRESULT {
                if (!self) return S_OK;
                if (FAILED(result) || !controller) self->fail();
                else self->attach(controller);
                return S_OK;
            });
        if (FAILED(environment_->CreateCoreWebView2Controller(reinterpret_cast<HWND>(winId()), handler.Get()))) fail();
    }

    void attach(ICoreWebView2Controller* controller) {
        controller_ = controller;
        if (FAILED(controller_->get_CoreWebView2(&view_))) return fail();
        ComPtr<ICoreWebView2Settings> settings;
        if (FAILED(view_->get_Settings(&settings))) return fail();
        settings->put_AreDevToolsEnabled(FALSE);
        settings->put_AreDefaultScriptDialogsEnabled(FALSE);
        settings->put_AreDefaultContextMenusEnabled(FALSE);
        settings->put_AreHostObjectsAllowed(FALSE);
        settings->put_IsStatusBarEnabled(FALSE);

        const QPointer<WindowsHtmlHost> self(this);
        EventRegistrationToken token{};
        const auto navigation = Callback<ICoreWebView2NavigationStartingEventHandler>(
            [self](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
                LPWSTR uri = nullptr;
                args->get_Uri(&uri);
                const bool local = uri && std::wstring_view(uri) == document_url;
                CoTaskMemFree(uri);
                if (!local) args->put_Cancel(TRUE);
                else if (self) self->last_state_.clear();
                return S_OK;
            });
        const auto new_window = Callback<ICoreWebView2NewWindowRequestedEventHandler>(
            [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT {
                return args->put_Handled(TRUE);
            });
        const auto resource = Callback<ICoreWebView2WebResourceRequestedEventHandler>(
            [self](ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs* args) -> HRESULT {
                return self ? self->serve(args) : E_ABORT;
            });
        const auto message = Callback<ICoreWebView2WebMessageReceivedEventHandler>(
            [self](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) -> HRESULT {
                if (!self) return S_OK;
                LPWSTR source = nullptr;
                args->get_Source(&source);
                const bool local = source && std::wstring_view(source) == document_url;
                CoTaskMemFree(source);
                if (!local) return S_OK;
                LPWSTR payload = nullptr;
                if (SUCCEEDED(args->TryGetWebMessageAsString(&payload)) && payload) {
                    const auto length = std::wstring_view(payload).size();
                    const auto text = length <= 1024 * 1024 ? QString::fromWCharArray(payload, length) : QString{};
                    CoTaskMemFree(payload);
                    if (!text.isEmpty()) self->receive(text);
                }
                return S_OK;
            });
        if (FAILED(view_->add_NavigationStarting(navigation.Get(), &token))
            || FAILED(view_->add_NewWindowRequested(new_window.Get(), &token))
            || FAILED(view_->AddWebResourceRequestedFilter(L"*", COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL))
            || FAILED(view_->add_WebResourceRequested(resource.Get(), &token))
            || FAILED(view_->add_WebMessageReceived(message.Get(), &token))) return fail();
        update_bounds();
        controller_->put_IsVisible(TRUE);
        if (FAILED(view_->Navigate(document_url))) fail();
    }

    HRESULT serve(ICoreWebView2WebResourceRequestedEventArgs* args) {
        ComPtr<ICoreWebView2WebResourceRequest> request;
        if (FAILED(args->get_Request(&request))) return E_FAIL;
        LPWSTR uri = nullptr;
        request->get_Uri(&uri);
        const std::wstring url = uri ? uri : L"";
        CoTaskMemFree(uri);
        const auto path = url.starts_with(origin) ? url.substr(std::wstring_view(origin).size()) : std::wstring{};
        QByteArray body;
        auto headers = L"Content-Type: text/plain; charset=utf-8\r\nX-Content-Type-Options: nosniff";
        if (path == L"index.html") {
            body = web_asset("index.html");
            headers = document_headers;
        } else if (path == L"styles.css") {
            body = web_asset("styles.css");
            headers = L"Content-Type: text/css; charset=utf-8\r\nX-Content-Type-Options: nosniff";
        } else if (path == L"app.js") {
            body = web_asset("app.js");
            headers = L"Content-Type: text/javascript; charset=utf-8\r\nX-Content-Type-Options: nosniff";
        }
        ComPtr<IStream> stream;
        stream.Attach(SHCreateMemStream(reinterpret_cast<const BYTE*>(body.constData()), static_cast<UINT>(body.size())));
        ComPtr<ICoreWebView2WebResourceResponse> response;
        const auto result = environment_->CreateWebResourceResponse(stream.Get(), body.isEmpty() ? 404 : 200,
            body.isEmpty() ? L"Not Found" : L"OK", headers, &response);
        return SUCCEEDED(result) ? args->put_Response(response.Get()) : result;
    }

    void receive(const QString& message) {
        if (!is_state_request(message)) {
            bridge_.dispatch(message);
            return;
        }
        const auto state = bridge_.state();
        if (state != last_state_ && SUCCEEDED(view_->PostWebMessageAsJson(reinterpret_cast<LPCWSTR>(state.utf16())))) {
            last_state_ = state;
        }
        status_->hide();
    }

    void update_bounds() {
        if (!controller_) return;
        RECT bounds{};
        if (GetClientRect(reinterpret_cast<HWND>(winId()), &bounds)) controller_->put_Bounds(bounds);
    }

    WebWindow& bridge_;
    QLabel* status_{};
    bool initialized_com_{};
    QString last_state_;
    ComPtr<ICoreWebView2Environment> environment_;
    ComPtr<ICoreWebView2Controller> controller_;
    ComPtr<ICoreWebView2> view_;
};

#elif defined(Q_OS_ANDROID)

constexpr char host_class[] = "team/agentspc/HtmlHost";
QPointer<WebWindow> android_bridge;
QString android_last_state;

#endif

}  // namespace

#ifdef Q_OS_ANDROID
extern "C" JNIEXPORT void JNICALL Java_team_agentspc_HtmlHost_receive(JNIEnv* env, jclass, jstring payload) {
    if (!payload || env->GetStringLength(payload) > 1024 * 1024) return;
    const auto message = QJniObject(payload).toString();
    QMetaObject::invokeMethod(QCoreApplication::instance(), [message] {
        if (!android_bridge) return;
        if (!is_state_request(message)) {
            android_bridge->dispatch(message);
            return;
        }
        const auto state = android_bridge->state();
        if (state == android_last_state) return;
        android_last_state = state;
        const auto value = QJniObject::fromString(state);
        QJniObject::callStaticMethod<void>(host_class, "deliver", "(Ljava/lang/String;)V", value.object<jstring>());
    }, Qt::QueuedConnection);
}
#endif

QWidget* create_html_host(WebWindow& bridge, QWidget* parent) {
#ifdef Q_OS_WIN
    return new WindowsHtmlHost(bridge, parent);
#elif defined(Q_OS_ANDROID)
    auto* host = new QWidget(parent);
    android_bridge = &bridge;
    android_last_state.clear();
    QTimer::singleShot(0, host, [] {
        const auto activity = QNativeInterface::QAndroidApplication::context();
        const auto html = QJniObject::fromString(QString::fromUtf8(web_asset("index.html")));
        const auto css = QJniObject::fromString(QString::fromUtf8(web_asset("styles.css")));
        const auto js = QJniObject::fromString(QString::fromUtf8(web_asset("app.js")));
        QJniObject::callStaticMethod<void>(host_class, "show",
            "(Landroid/app/Activity;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V",
            activity.object(), html.object<jstring>(), css.object<jstring>(), js.object<jstring>());
    });
    return host;
#else
    Q_UNUSED(bridge);
    return new QLabel(QStringLiteral("此平台尚不支持 Agents-PC Team 的 HTML 界面。"), parent);
#endif
}
