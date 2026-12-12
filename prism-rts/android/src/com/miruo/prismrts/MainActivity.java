package com.miruo.prismrts;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.*;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Scanner;

public final class MainActivity extends Activity {
    private static final Uri ORIGIN = Uri.parse("https://appassets.androidplatform.net");
    private static final int IMPORT = 1, EXPORT = 2;
    private final ArrayList<WebMessagePort> endpoints = new ArrayList<>();
    private FrameLayout screens;
    private WebView battle, lab, current;
    private String adapter;
    private ValueCallback<Uri[]> upload;
    private String download;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        screens = new FrameLayout(this);
        setContentView(screens);
        try (Scanner in = new Scanner(getResources().openRawResource(R.raw.tablet), "UTF-8")) {
            adapter = in.useDelimiter("\\A").next();
        }
        battle = current = createScreen("/");
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::onBackPressed);
        }
    }

    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (!focused) return;
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController bars = getWindow().getInsetsController();
            bars.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            bars.hide(WindowInsets.Type.systemBars());
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_FULLSCREEN);
        }
    }

    private WebView createScreen(String path) {
        WebView view = new WebView(this);
        view.setBackgroundColor(0xff11171d);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportMultipleWindows(true); // Block popups unless explicitly handled.
        view.setWebViewClient(new LocalContent());
        view.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView source, ValueCallback<Uri[]> callback,
                                                       FileChooserParams params) {
                if (source != lab || source != current || upload != null) return false;
                upload = callback;
                pickDocument(IMPORT, null);
                return true;
            }
        });
        screens.addView(view);
        view.loadUrl(ORIGIN + path);
        return view;
    }

    private final class LocalContent extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            // Both entry points are loaded by the app. Only allow in-page lab links.
            Uri uri = request.getUrl();
            return view != lab || !uri.toString().startsWith(ORIGIN + "/lab.html#");
        }

        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            String path = uri.getEncodedPath();
            if ("https".equals(uri.getScheme()) && ORIGIN.getAuthority().equals(uri.getEncodedAuthority())
                    && "GET".equals(request.getMethod()) && path != null
                    && path.matches("/([a-zA-Z0-9_-]+\\.(html|js|css))?")) {
                String file = path.equals("/") ? "index.html" : path.substring(1);
                String type = file.endsWith(".js") ? "text/javascript"
                        : file.endsWith(".css") ? "text/css" : "text/html";
                try {
                    return new WebResourceResponse(type, "UTF-8", 200, "OK",
                            Collections.singletonMap("Content-Security-Policy",
                                    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                                    + "img-src data:; connect-src blob:; base-uri 'none'; form-action 'none'"),
                            getAssets().open(file));
                } catch (IOException ignored) { }
            }
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, null);
        }

        @Override public void onPageFinished(WebView view, String url) {
            // Give just this local main frame a port. No global JavaScript interface.
            view.evaluateJavascript(adapter, ready -> {
                if (!"true".equals(ready) || isDestroyed()) return;
                WebMessagePort[] ports = view.createWebMessageChannel();
                endpoints.add(ports[0]);
                ports[0].setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
                    @Override public void onMessage(WebMessagePort port, WebMessage message) {
                        if (view == current && !isDestroyed()) handleMessage(message.getData());
                    }
                });
                view.postWebMessage(new WebMessage("", new WebMessagePort[] { ports[1] }), ORIGIN);
            });
        }
    }

    private void handleMessage(String message) {
        if ("battle".equals(message)) {
            show(battle);
        } else if ("lab".equals(message) || "reports".equals(message)) {
            String hash = message.equals("reports") ? "#reports" : "#balance";
            if (lab == null) lab = createScreen("/lab.html" + hash);
            else lab.evaluateJavascript("location.hash = '" + hash + "'", null);
            show(lab);
        } else if (message != null && download == null) {
            int split = message.indexOf('\n');
            if (split < 1 || split > 110 || message.length() > 4194304 + 111) return;
            String name = message.substring(0, split);
            if (!name.matches("prism-[a-zA-Z0-9_-]+\\.json")) return;
            download = message.substring(split + 1);
            pickDocument(EXPORT, name);
        }
    }

    private void show(WebView next) {
        current.setVisibility(View.GONE);
        current.onPause();
        current = next;
        current.setVisibility(View.VISIBLE);
        current.onResume();
        current.requestFocus();
    }

    @Override public void onBackPressed() {
        if (current == lab) show(battle);
        else battle.evaluateJavascript(
                "(() => { const d = document.querySelector('dialog[open]'); if (d) d.close(); return !!d })()",
                closed -> { if ("false".equals(closed)) moveTaskToBack(true); });
    }

    @Override protected void onPause() {
        current.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        current.onResume();
    }

    @Override protected void onDestroy() {
        if (upload != null) upload.onReceiveValue(null);
        for (WebMessagePort endpoint : endpoints) endpoint.close();
        screens.removeAllViews();
        battle.destroy();
        if (lab != null) lab.destroy();
        super.onDestroy();
    }

    private void pickDocument(int code, String name) {
        Intent intent = new Intent(code == IMPORT ? Intent.ACTION_OPEN_DOCUMENT : Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE).setType("application/json");
        if (name != null) intent.putExtra(Intent.EXTRA_TITLE, name);
        try {
            startActivityForResult(intent, code);
        } catch (ActivityNotFoundException e) {
            onActivityResult(code, RESULT_CANCELED, null);
            notifyUser("找不到系统文件选择器");
        }
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        boolean selected = uri != null && "content".equals(uri.getScheme());
        if (code == IMPORT && upload != null) {
            upload.onReceiveValue(selected ? new Uri[] { uri } : null);
            upload = null;
        } else if (code == EXPORT && download != null) {
            String json = download;
            download = null;
            if (selected) new Thread(() -> {
                try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                    if (out == null) throw new IOException();
                    out.write(json.getBytes(StandardCharsets.UTF_8));
                } catch (IOException | SecurityException error) {
                    notifyUser("保存失败，请重新选择位置");
                    return;
                }
                notifyUser("已保存 JSON 文件");
            }).start();
        }
    }

    private void notifyUser(String message) {
        runOnUiThread(() -> Toast.makeText(this, message, Toast.LENGTH_SHORT).show());
    }
}
