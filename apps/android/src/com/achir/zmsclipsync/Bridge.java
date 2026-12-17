package com.achir.zmsclipsync;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.FutureTask;

/**
 * 網頁呼叫的 Android 功能（window.ZMSAndroid）：剪貼簿（clip）、存檔分享（saveBegin／saveChunk／saveEnd）、開網址、版本資訊。
 * JavaScript 介面在背景執行緒執行；回傳值一律是 JSON 字串。
 */
final class Bridge {
    static final String ROOT_DIR = "資料助秘跨裝置同步剪貼簿";
    final MainActivity a;
    final Clip clip;
    final Map<String, Out> saves = new HashMap<>();

    static final class Out { OutputStream out; Uri uri; File file; String name; String mime; }

    Bridge(MainActivity a) { this.a = a; this.clip = new Clip(a); }

    static String ok(Object... kv) {
        JSONObject o = new JSONObject();
        try { o.put("status", "ok"); for (int i = 0; i + 1 < kv.length; i += 2) o.put((String) kv[i], kv[i + 1]); } catch (Exception ignored) { }
        return o.toString();
    }
    static String err(Exception e) {
        JSONObject o = new JSONObject();
        try { o.put("status", "error"); o.put("message", String.valueOf(e.getMessage())); } catch (Exception ignored) { }
        return o.toString();
    }

    static String version(Context c) {
        try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; } catch (Exception e) { return "0"; }
    }

    @JavascriptInterface
    public String getVersion() { return version(a); }

    @JavascriptInterface
    public String appInfo() { return ok("name", a.getString(R.string.app_name), "version", version(a), "platform", "android", "sdk", Build.VERSION.SDK_INT, "model", Build.MODEL); }

    /** 剪貼簿：cmd＝clip_info／clip_read／clip_write_text／clip_write_image，args＝JSON 陣列。在主執行緒執行（Android 要求有焦點的畫面才能讀）。 */
    @JavascriptInterface
    public String clip(final String cmd, final String argsJson) {
        FutureTask<String> t = new FutureTask<>(new Callable<String>() {
            public String call() {
                try {
                    JSONArray args = argsJson == null || argsJson.isEmpty() ? new JSONArray() : new JSONArray(argsJson);
                    switch (cmd) {
                        case "clip_info": return clip.info().toString();
                        case "clip_read": return clip.read().toString();
                        case "clip_write_text": return clip.writeText(args.optString(0, "")).toString();
                        case "clip_write_image": return clip.writeImage(args.optString(0, "")).toString();
                        case "app_info": return appInfo();
                        default: return err(new Exception("不支援 " + cmd));
                    }
                } catch (Exception e) { return err(e); }
            }
        });
        a.runOnUiThread(t);
        try { return t.get(); } catch (Exception e) { return err(e); }
    }

    // ---- 匯出的備份、圖片：存到「下載/資料助秘跨裝置同步剪貼簿」並開分享選單（網頁的 P.saveBlob 用）----
    @JavascriptInterface
    public String saveBegin(String name, String mime) {
        try {
            Out o = new Out();
            o.name = name.replaceAll("[\\\\/:*?\"<>|]", "_");
            o.mime = mime == null || mime.isEmpty() ? "application/octet-stream" : mime;
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, o.name);
                v.put(MediaStore.MediaColumns.MIME_TYPE, o.mime);
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + ROOT_DIR);
                v.put(MediaStore.MediaColumns.IS_PENDING, 1);
                ContentResolver cr = a.getContentResolver();
                o.uri = cr.insert(MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), v);
                if (o.uri == null) throw new Exception("無法在「下載」資料夾建立檔案");
                o.out = cr.openOutputStream(o.uri, "w");
            } else {
                o.file = new File(new File(a.getExternalFilesDir(null), ROOT_DIR), o.name);
                o.file.getParentFile().mkdirs();
                o.out = new FileOutputStream(o.file);
            }
            String id = String.valueOf(System.nanoTime());
            synchronized (saves) { saves.put(id, o); }
            return ok("id", id);
        } catch (Exception e) { return err(e); }
    }

    @JavascriptInterface
    public String saveChunk(String id, String b64) {
        Out o;
        synchronized (saves) { o = saves.get(id); }
        if (o == null) return err(new Exception("存檔已中斷"));
        try { o.out.write(Base64.decode(b64, Base64.DEFAULT)); return ok(); } catch (Exception e) { abort(o); return err(e); }
    }

    @JavascriptInterface
    public String saveEnd(String id) {
        Out o;
        synchronized (saves) { o = saves.remove(id); }
        if (o == null) return err(new Exception("存檔已中斷"));
        try {
            o.out.close();
            if (o.uri != null) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.IS_PENDING, 0);
                a.getContentResolver().update(o.uri, v, null, null);
                final Intent send = new Intent(Intent.ACTION_SEND).setType(o.mime).putExtra(Intent.EXTRA_STREAM, o.uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                a.runOnUiThread(() -> { try { a.startActivity(Intent.createChooser(send, "分享檔案").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)); } catch (Exception ignored) { } });
            }
            return ok("path", (Build.VERSION.SDK_INT >= 29 ? "下載/" : "App 資料夾/") + ROOT_DIR + "/" + o.name);
        } catch (Exception e) { abort(o); return err(e); }
    }

    void abort(Out o) {
        try { o.out.close(); } catch (Exception ignored) { }
        try { if (o.uri != null) a.getContentResolver().delete(o.uri, null, null); else if (o.file != null) o.file.delete(); } catch (Exception ignored) { }
    }

    /** 只允許開啟 https 網址（使用說明、GitHub 下載新版） */
    @JavascriptInterface
    public boolean openUrl(String url) {
        if (url == null || !url.startsWith("https://")) return false;
        try { a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return true; } catch (Exception e) { return false; }
    }
}
