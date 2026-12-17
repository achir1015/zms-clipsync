package com.achir.zmsclipsync;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.os.PersistableBundle;
import android.util.Base64;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;

/**
 * 原生剪貼簿（網頁的 P.native 用；回傳格式和 iPhone 版相同）。
 * 變更序號用 ClipDescription 的時間戳記：只看描述不會讀到內容，Android 12 以上也不會跳「已從剪貼簿貼上」提示。
 * 圖片：讀別的 App 複製的 content:// 圖片轉 PNG；寫入時存到快取資料夾，由 ClipProvider 提供給貼上的 App。
 */
final class Clip {
    final Context c;
    final ClipboardManager cm;
    static final int MAX_SIDE = 4096;

    Clip(Context c) { this.c = c; this.cm = (ClipboardManager) c.getSystemService(Context.CLIPBOARD_SERVICE); }

    long count() {
        ClipDescription d = cm.getPrimaryClipDescription();
        return d == null ? 0 : d.getTimestamp();
    }

    JSONObject info() throws Exception {
        JSONObject o = new JSONObject();
        ClipDescription d = cm.getPrimaryClipDescription();
        boolean img = false, txt = false;
        if (d != null) for (int i = 0; i < d.getMimeTypeCount(); i++) {
            String m = d.getMimeType(i);
            if (m.startsWith("image/")) img = true;
            else if (m.startsWith("text/")) txt = true;
            else if (m.equals(ClipDescription.MIMETYPE_TEXT_URILIST)) txt = true;
        }
        boolean secret = d != null && isSensitive(d);
        o.put("status", "ok"); o.put("count", d == null ? 0 : d.getTimestamp());
        o.put("hasText", txt && !secret); o.put("hasImage", img && !secret); o.put("hasURL", false); o.put("sensitive", secret);
        return o;
    }

    /** 密碼管理 App 會標記「敏感內容」（Android 13 起的 EXTRA_IS_SENSITIVE），這類不記錄 */
    static boolean isSensitive(ClipDescription d) {
        PersistableBundle x = d.getExtras();
        return x != null && (x.getBoolean("android.content.extra.IS_SENSITIVE", false));
    }

    JSONObject read() throws Exception {
        JSONObject o = new JSONObject();
        o.put("status", "ok"); o.put("count", count());
        ClipData cd = cm.getPrimaryClip();
        ClipDescription d = cm.getPrimaryClipDescription();
        if (cd == null || cd.getItemCount() == 0 || (d != null && isSensitive(d))) { o.put("kind", "none"); return o; }
        ClipData.Item it = cd.getItemAt(0);
        Uri u = it.getUri();
        if (u != null) {
            String type = null;
            try { type = c.getContentResolver().getType(u); } catch (Exception ignored) { }
            if ((type != null && type.startsWith("image/")) || (d != null && d.hasMimeType("image/*"))) {
                String png = uriToPngB64(u);
                if (png != null) { o.put("kind", "image"); o.put("png", png); return o; }
            }
        }
        CharSequence t = it.getText();
        if (t == null) { try { t = it.coerceToText(c); } catch (Exception ignored) { } }
        if (t != null && t.length() > 0) { o.put("kind", "text"); o.put("text", t.toString()); }
        else o.put("kind", "none");
        return o;
    }

    /** content:// 圖片 → PNG（太大的縮到 4096） */
    String uriToPngB64(Uri u) {
        try {
            BitmapFactory.Options op = new BitmapFactory.Options();
            op.inJustDecodeBounds = true;
            try (InputStream in = c.getContentResolver().openInputStream(u)) { BitmapFactory.decodeStream(in, null, op); }
            if (op.outWidth <= 0) return null;
            int sample = 1;
            while (op.outWidth / sample > MAX_SIDE * 2 || op.outHeight / sample > MAX_SIDE * 2) sample *= 2;
            BitmapFactory.Options op2 = new BitmapFactory.Options();
            op2.inSampleSize = sample;
            Bitmap bm;
            try (InputStream in = c.getContentResolver().openInputStream(u)) { bm = BitmapFactory.decodeStream(in, null, op2); }
            if (bm == null) return null;
            int w = bm.getWidth(), h = bm.getHeight();
            if (Math.max(w, h) > MAX_SIDE) {
                float k = (float) MAX_SIDE / Math.max(w, h);
                bm = Bitmap.createScaledBitmap(bm, Math.round(w * k), Math.round(h * k), true);
            }
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            bm.compress(Bitmap.CompressFormat.PNG, 100, bo);
            return Base64.encodeToString(bo.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) { return null; }
    }

    JSONObject writeText(String s) throws Exception {
        cm.setPrimaryClip(ClipData.newPlainText("資料助秘剪貼簿", s == null ? "" : s));
        JSONObject o = new JSONObject();
        o.put("status", "ok"); o.put("count", count());
        return o;
    }

    JSONObject writeImage(String b64) throws Exception {
        JSONObject o = new JSONObject();
        byte[] png = Base64.decode(b64, Base64.DEFAULT);
        File dir = new File(c.getCacheDir(), "clip");
        dir.mkdirs();
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) f.delete();        // 只留最新一張
        File f = new File(dir, "clip-" + System.currentTimeMillis() + ".png");
        try (FileOutputStream out = new FileOutputStream(f)) { out.write(png); }
        Uri u = Uri.parse("content://" + ClipProvider.AUTH + "/" + f.getName());
        cm.setPrimaryClip(ClipData.newUri(c.getContentResolver(), "資料助秘剪貼簿圖片", u));
        o.put("status", "ok"); o.put("count", count());
        return o;
    }
}
