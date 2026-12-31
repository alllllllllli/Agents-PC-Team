package team.agentspc;

import android.app.Activity;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

public final class HtmlHost {
    private static final String ORIGIN = "https://app.agents-pc-team.invalid/";
    private static final String DOCUMENT = ORIGIN + "index.html";
    private static final Handler UI = new Handler(Looper.getMainLooper());
    private static final Map<String, String> ASSET_HEADERS = assetHeaders();

    private static WeakReference<WebView> active = new WeakReference<>(null);

    private HtmlHost() {}

    private static Map<String, String> assetHeaders() {
        Map<String, String> headers = new HashMap<>();
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("Content-Security-Policy", "default-src 'none'; script-src 'self'; "
                + "style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                + "font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
        return Collections.unmodifiableMap(headers);
    }

    public static void show(Activity activity, String html, String css, String js) {
        UI.post(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) return;
            WebView previous = active.get();
            if (previous != null) {
                if (previous.getParent() instanceof ViewGroup) {
                    ((ViewGroup) previous.getParent()).removeView(previous);
                }
                previous.destroy();
            }

            WebView view = new WebView(activity);
            WebSettings settings = view.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            view.setWebViewClient(new Assets(html, css, js));
            view.addJavascriptInterface(new Bridge(), "agentsPcTeamNative");

            configureViewport(activity, view);
            activity.addContentView(view, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            active = new WeakReference<>(view);
            view.loadUrl(DOCUMENT);
        });
    }

    @SuppressWarnings("deprecation")
    private static void configureViewport(Activity activity, WebView view) {
        activity.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        if (Build.VERSION.SDK_INT < 35 || activity.getApplicationInfo().targetSdkVersion < 35) return;

        view.setOnApplyWindowInsetsListener((target, windowInsets) -> {
            int protectedAreas = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()
                    | WindowInsets.Type.ime();
            var insets = windowInsets.getInsets(protectedAreas);
            var margins = (ViewGroup.MarginLayoutParams) target.getLayoutParams();
            if (margins.leftMargin != insets.left || margins.topMargin != insets.top
                    || margins.rightMargin != insets.right || margins.bottomMargin != insets.bottom) {
                margins.setMargins(insets.left, insets.top, insets.right, insets.bottom);
                target.setLayoutParams(margins);
            }
            return WindowInsets.CONSUMED;
        });
    }

    public static void deliver(String state) {
        UI.post(() -> {
            WebView view = active.get();
            if (view != null) ((Assets) view.getWebViewClient()).deliver(view, state);
        });
    }

    private static native void receive(String payload);

    public static final class Bridge {
        @JavascriptInterface
        public void postMessage(String payload) {
            if (payload != null && payload.length() <= 1024 * 1024) receive(payload);
        }
    }

    private static final class Assets extends WebViewClient {
        private final byte[] html;
        private final byte[] css;
        private final byte[] js;
        private boolean documentLoaded;
        private String latestState;

        Assets(String html, String css, String js) {
            this.html = html.getBytes(StandardCharsets.UTF_8);
            this.css = css.getBytes(StandardCharsets.UTF_8);
            this.js = js.getBytes(StandardCharsets.UTF_8);
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            documentLoaded = false;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (active.get() != view || !DOCUMENT.equals(url)) return;
            documentLoaded = true;
            if (latestState != null) deliver(view, latestState);
        }

        private void deliver(WebView view, String state) {
            latestState = state;
            if (!documentLoaded) return;
            view.evaluateJavascript("window.dispatchEvent(new MessageEvent('agents-pc-team-state', {"
                    + "data: JSON.parse(" + JSONObject.quote(state) + ")}));", null);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !request.isForMainFrame() || !DOCUMENT.equals(request.getUrl().toString());
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if ("GET".equals(request.getMethod())) {
                switch (request.getUrl().toString()) {
                    case DOCUMENT:
                        return asset("text/html", html);
                    case ORIGIN + "styles.css":
                        return asset("text/css", css);
                    case ORIGIN + "app.js":
                        return asset("text/javascript", js);
                    default:
                        break;
                }
            }
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                    Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
        }

        private WebResourceResponse asset(String type, byte[] body) {
            return new WebResourceResponse(type, "UTF-8", 200, "OK", ASSET_HEADERS,
                    new ByteArrayInputStream(body));
        }
    }
}
