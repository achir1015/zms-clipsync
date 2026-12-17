package com.achir.zmsclipsync;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.webkit.ConsoleMessage;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * 資料助秘跨裝置同步剪貼簿 — Android 版
 * 用 WebView 開啟和線上版同一份網頁（放在 APK 的 assets/web），資料存在手機的 IndexedDB。
 * 網頁從 https://appassets.androidplatform.net/ 載入（安全來源：IndexedDB、WebRTC 可以用），由 shouldInterceptRequest 回傳 assets 裡的檔案。
 * 原生功能走 JavaScript 橋 Bridge（window.ZMSAndroid）：讀寫剪貼簿（文字、圖片）、存檔分享、開網址。
 * Android 只允許「畫面在前面」的 App 讀剪貼簿 → 回到 App（視窗取得焦點）時通知網頁檢查一次。
 * 在其他 App 按「分享」選這個 App：文字或圖片直接存成一筆。
 */
public class MainActivity extends Activity {
    static final String TAG = "ZMSClipSync";
    static final String ORIGIN = "https://appassets.androidplatform.net";
    static final int REQ_FILES = 11;

    WebView web;
    Bridge bridge;
    JSONObject pendingShare;
    boolean pageReady;
    long lastBack = 0;
    ValueCallback<Uri[]> fileCb;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        web = new WebView(this);
        web.setBackgroundColor(0xFFFFFFFF);
        setContentView(web);
        WebView.setWebContentsDebuggingEnabled(BuildFlags.DEBUG);   // python apps/android/build.py debug 才開（chrome://inspect）

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);   // 語音教學一句接一句自動播放
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setSupportZoom(false);
        s.setTextZoom(100);   // 不跟著系統字型大小放大，工具列才不會擠在一起
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setUserAgentString(s.getUserAgentString() + " ZMSClipSyncAndroid/" + Bridge.version(this));

        bridge = new Bridge(this);
        web.addJavascriptInterface(bridge, "ZMSAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!ORIGIN.equals(u.getScheme() + "://" + u.getHost())) return null;
                return serve(u.getPath());
            }

            @Override
            public void onPageFinished(WebView v, String url) { pageReady = true; deliverShare(); }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (ORIGIN.equals(u.getScheme() + "://" + u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception ignored) { }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.d(TAG, m.message() + " @" + m.sourceId() + ":" + m.lineNumber());
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView v, String url, String msg, final JsResult r) {
                new AlertDialog.Builder(MainActivity.this).setMessage(msg)
                        .setPositiveButton("確定", (d, w) -> r.confirm())
                        .setNegativeButton("取消", (d, w) -> r.cancel())
                        .setOnCancelListener(d -> r.cancel()).show();
                return true;
            }

            @Override
            public boolean onJsAlert(WebView v, String url, String msg, final JsResult r) {
                new AlertDialog.Builder(MainActivity.this).setMessage(msg)
                        .setPositiveButton("確定", (d, w) -> r.confirm())
                        .setOnCancelListener(d -> r.confirm()).show();
                return true;
            }

            // 還原備份、匯入圖片：開手機的檔案選擇器
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCb != null) fileCb.onReceiveValue(null);
                fileCb = cb;
                String[] types = p.getAcceptTypes();
                String accept = types != null && types.length > 0 ? String.join(",", types) : "";
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                java.util.List<String> m = new java.util.ArrayList<>();
                if (accept.contains("json")) { m.add("application/json"); m.add("application/octet-stream"); }
                if (accept.contains("image")) m.add("image/*");
                if (accept.contains("text") || accept.contains("txt")) m.add("text/*");
                i.setType("*/*");
                if (!m.isEmpty()) i.putExtra(Intent.EXTRA_MIME_TYPES, m.toArray(new String[0]));
                try { startActivityForResult(i, REQ_FILES); } catch (Exception e) { fileCb = null; return false; }
                return true;
            }

            // 不需要鏡頭、麥克風
            @Override
            public void onPermissionRequest(final PermissionRequest r) { runOnUiThread(r::deny); }
        });

        web.loadUrl(ORIGIN + "/index.html");
        takeShare(getIntent());
    }

    @Override
    protected void onNewIntent(Intent i) { super.onNewIntent(i); takeShare(i); }

    /** 其他 App「分享」送來的文字或圖片 */
    void takeShare(Intent i) {
        if (i == null || !Intent.ACTION_SEND.equals(i.getAction())) return;
        try {
            JSONObject o = new JSONObject();
            String type = i.getType() == null ? "" : i.getType();
            if (type.startsWith("image/")) {
                Uri u = i.getParcelableExtra(Intent.EXTRA_STREAM);
                String png = u == null ? null : bridge.clip.uriToPngB64(u);
                if (png == null) return;
                o.put("kind", "image"); o.put("png", png);
            } else {
                String t = i.getStringExtra(Intent.EXTRA_TEXT);
                if (t == null || t.isEmpty()) return;
                String subj = i.getStringExtra(Intent.EXTRA_SUBJECT);
                o.put("kind", "text"); o.put("text", subj != null && !subj.isEmpty() && !t.contains(subj) ? subj + "\n" + t : t);
            }
            pendingShare = o;
            deliverShare();
        } catch (Exception e) { Log.w(TAG, "share", e); }
    }
    void deliverShare() {
        if (pendingShare == null || !pageReady) return;
        String q = pendingShare.toString();
        pendingShare = null;
        js("(function f(n){if(window.App&&App.fromShare&&window.LocalCore&&document.querySelector('#tabs button')){App.fromShare(" + q + ")}else if(n<80)setTimeout(function(){f(n+1)},300)})(0)");
    }

    /** 回到 App（視窗取得焦點）才能讀剪貼簿：通知網頁檢查一次 */
    @Override
    public void onWindowFocusChanged(boolean has) {
        super.onWindowFocusChanged(has);
        if (has && web != null) web.postDelayed(() -> js("window.__zmsActive&&window.__zmsActive()"), 250);
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req != REQ_FILES) { super.onActivityResult(req, res, data); return; }
        Uri[] out = null;
        if (res == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null) {
                out = new Uri[clip.getItemCount()];
                for (int i = 0; i < out.length; i++) out[i] = clip.getItemAt(i).getUri();
            } else if (data.getData() != null) out = new Uri[] { data.getData() };
        }
        if (fileCb != null) fileCb.onReceiveValue(out);
        fileCb = null;
    }

    /** 回傳 assets/web 裡的檔案 */
    WebResourceResponse serve(String path) {
        try {
            if (path == null || path.isEmpty()) path = "/";
            if (path.endsWith("/")) path += "index.html";
            String asset = "web" + Uri.decode(path);
            String m = mime(path);
            Map<String, String> h = new HashMap<>();
            h.put("Cache-Control", "no-store");
            h.put("Access-Control-Allow-Origin", ORIGIN);
            InputStream in = getAssets().open(asset);
            return new WebResourceResponse(m, m.startsWith("text") || m.endsWith("json") ? "utf-8" : null, 200, "OK", h, in);
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, null);
        }
    }

    static String mime(String p) {
        p = p.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".ico")) return "image/x-icon";
        if (p.endsWith(".mp3")) return "audio/mpeg";
        if (p.endsWith(".m4a")) return "audio/mp4";
        if (p.endsWith(".ttf")) return "font/ttf";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".wasm")) return "application/wasm";
        if (p.endsWith(".txt") || p.endsWith(".md")) return "text/plain";
        return "application/octet-stream";
    }

    /** 返回鍵：先關教學、對話框（網頁的 __zmsBack），都沒有就按兩次離開 */
    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(function(){try{return !!(window.__zmsBack&&window.__zmsBack())}catch(e){return false}})()", v -> {
            if ("true".equals(v)) return;
            long now = System.currentTimeMillis();
            if (now - lastBack < 2000) { finish(); return; }
            lastBack = now;
            Toast.makeText(this, "再按一次返回鍵離開", Toast.LENGTH_SHORT).show();
        });
    }

    void js(final String code) {
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript(code, null); });
    }

    @Override
    protected void onPause() { super.onPause(); web.onPause(); }

    @Override
    protected void onStop() { super.onStop(); web.evaluateJavascript("window.__zmsPause&&window.__zmsPause()", null); }

    @Override
    protected void onResume() { super.onResume(); web.onResume(); }

    @Override
    protected void onDestroy() {
        web.removeJavascriptInterface("ZMSAndroid");
        web.loadUrl("about:blank");
        web.destroy();
        web = null;
        super.onDestroy();
    }
}
