/**
 * 平台（Platform）：分辨「線上版」「電腦版」「手機 App」，並提供各自的連接層。
 * 電腦版網址帶 ?k=金鑰，由程式核心（Python＋內建 MariaDB）提供 /api/…（帳號、權限、剪貼簿歷史、互傳紀錄）。
 * 線上版／手機版沒有資料庫：歷史與設定存在這台裝置（IndexedDB），只有一位使用者。
 */
(function (global) {
  'use strict';

  const qs = new URLSearchParams(location.search);
  const KEY = qs.get('k') || sessionStorage.getItem('cs_k') || '';
  if (KEY) sessionStorage.setItem('cs_k', KEY);

  const P = {
    desktop: !!KEY,
    key: KEY,
    sid: sessionStorage.getItem('cs_sid') || '',
    user: null,        // 登入的使用者 { uid, name, is_admin, perms }
    state: null,       // /api/state
    onLoggedOut: null,
  };

  P.setSession = (s) => { P.sid = s || ''; if (s) sessionStorage.setItem('cs_sid', s); else sessionStorage.removeItem('cs_sid'); };

  async function req(name, opts, q) {
    const url = '/api/' + name + '?k=' + encodeURIComponent(KEY) + (q || '');
    let r;
    try {
      r = await fetch(url, Object.assign({ headers: { 'X-Session': P.sid } }, opts));
    } catch (e) {
      throw new Error('無法連到程式核心（可能已關閉），請重新開啟程式');
    }
    let j = null;
    try { j = await r.json(); } catch (e) { /* 非 JSON */ }
    if (!r.ok || !j || j.ok === false) {
      const msg = (j && j.error) || ('錯誤 ' + r.status);
      if (r.status === 401 && P.onLoggedOut) P.onLoggedOut();
      throw new Error(msg);
    }
    return j.data;
  }
  /** 線上版／手機 App：同樣的功能名稱交給本機核心（js/local/core.js） */
  const local = (name, body) => global.LocalCore.call(name, body || {});
  P.api = (name, body) => (!P.desktop ? local(name, body) : req(name, { method: 'POST', body: JSON.stringify(body || {}), headers: { 'X-Session': P.sid, 'Content-Type': 'application/json' } }));
  P.get = (name, params) => (!P.desktop ? local(name, params) : req(name, { method: 'GET' }, params ? '&' + new URLSearchParams(params).toString() : ''));

  /** 權限：線上版沒有帳號，一律可用；電腦版依使用者等級（0 無、1 查詢、2 維護） */
  P.level = (func) => {
    if (!P.desktop) return 2;
    if (!P.user) return 0;
    if (P.user.is_admin) return 2;
    return Number((P.user.perms || {})[func] || 0);
  };
  P.can = (func, lvl = 1) => P.level(func) >= lvl;
  P.need = (func, lvl, what) => {
    if (!P.can(func, lvl)) throw new Error(`您沒有「${what || func}」的權限，請洽系統管理員`);
  };

  // 手機 App 外殼：iPhone／iPad（window.ZMSIOS，由 App 注入）、Android（window.ZMSAndroid）
  P.ios = !!global.ZMSIOS;
  P.android = !!global.ZMSAndroid;
  P.mobileApp = P.ios || P.android;
  P.web = !P.desktop && !P.mobileApp;

  /** iPhone／iPad／Android App 的原生剪貼簿（不受瀏覽器限制：可讀寫圖片、不必先按按鈕） */
  P.native = P.ios && global.ZMSIOS.call ? (cmd, ...a) => global.ZMSIOS.call(cmd, ...a)
    : P.android && global.ZMSAndroid.clip ? async (cmd, ...a) => JSON.parse(global.ZMSAndroid.clip(cmd, JSON.stringify(a)))   // Android App 同樣格式
    : null;
  P.ownCount = -1;                                  // App 自己寫入剪貼簿後的變更序號（自動記錄時略過，避免重複）
  const u8b64 = (u8) => { let bin = ''; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(bin); };
  P.nativeWriteText = async (text) => { const r = await P.native('clip_write_text', String(text)); P.ownCount = r.count; return r; };
  P.nativeWriteImage = async (blob) => { const r = await P.native('clip_write_image', u8b64(new Uint8Array(await blob.arrayBuffer()))); if (r.status !== 'ok') throw new Error(r.message); P.ownCount = r.count; return r; };

  /** 快速鍵顯示：Mac 用 ⌥⇧V 寫法，Windows 用 Alt＋Shift＋V */
  P.isMac = () => !!(P.desktop && P.state && P.state.mac);
  P.keyLabel = (c) => {
    if (!c) return '';
    if (P.isMac()) return c.split('+').map((x) => ({ Alt: '⌥', Option: '⌥', Shift: '⇧', Cmd: '⌘', Ctrl: '⌃', Space: '空白鍵' })[x] || x).join('');
    return c.replace(/\+/g, '＋');
  };

  /** 這台裝置的平台名稱 */
  P.platformName = () => {
    if (P.ios) return /iPad/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent)) ? 'iPad' : 'iPhone';
    if (P.android) return 'Android';
    if (!P.desktop) return '線上版';
    return /Mac/.test(navigator.platform || navigator.userAgent) ? 'Mac' : 'Windows';
  };
  /** 裝置代號（第一次開啟時產生，存在這台裝置） */
  P.deviceId = (() => {
    let id = localStorage.getItem('cs.deviceId');
    if (!id) {
      const a = new Uint8Array(9); crypto.getRandomValues(a);
      id = Array.from(a, (x) => x.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('cs.deviceId', id);
    }
    return id;
  })();

  /** 圖片／檔案內容的網址（電腦版由程式核心提供；線上版由 LocalCore 給 blob 網址） */
  P.mediaUrl = (id, f) => (P.desktop ? '/clip-media/' + id + '?k=' + encodeURIComponent(KEY) + '&s=' + encodeURIComponent(P.sid) + (f ? '&f=' + encodeURIComponent(f) : '') : null);
  P.mediaBlob = async (id, f) => {
    if (!P.desktop) return global.LocalCore.blob(id, f);
    const r = await fetch(P.mediaUrl(id, f));
    if (!r.ok) throw new Error('讀不到內容（可能已被刪除）');
    return r.blob();
  };

  /** 放進這台裝置的剪貼簿：電腦版交給程式核心（可放圖片、檔案）；網頁用瀏覽器剪貼簿（需要使用者剛按過按鈕） */
  P.copyClip = async (clip, opts) => {
    if (P.desktop) return P.api('clip_copy', Object.assign({ id: clip.id }, opts || {}));
    if (clip.kind === 'text' && clip.text == null) clip = await P.api('clip_get', { id: clip.id });   // 清單只有摘要，要拿完整文字
    if (P.native && clip.kind === 'text') return P.nativeWriteText(clip.text || '');
    if (P.native && clip.kind === 'image') return P.nativeWriteImage(await P.mediaBlob(clip.id));
    if (clip.kind === 'text') return navigator.clipboard.writeText(clip.text || '');
    if (clip.kind === 'image' && global.ClipboardItem) {
      const b = await P.mediaBlob(clip.id);
      return navigator.clipboard.write([new global.ClipboardItem({ 'image/png': b })]);
    }
    throw new Error(P.mobileApp ? '手機不能把檔案放進剪貼簿，請按「另存」用分享選單存到檔案' : '瀏覽器不能把檔案放進剪貼簿，請按「另存」');
  };
  P.copyText = async (text, opts) => {
    if (P.desktop) return P.api('text_copy', Object.assign({ text }, opts || {}));
    if (P.native) await P.nativeWriteText(text); else await navigator.clipboard.writeText(text);
    if (opts && opts.save) return global.LocalCore.call('text_copy', Object.assign({ text }, opts));
    return {};
  };

  /** 存檔（Blob）：Android App → 「下載/資料助秘跨裝置同步剪貼簿」＋分享選單；iPhone／iPad App → 分享選單；網頁 → 瀏覽器下載 */
  P.saveBlob = async (blob, filename) => {
    if (P.desktop) {                      // 電腦版：存到「文件\資料助秘跨裝置同步剪貼簿」並在檔案總管顯示
      const u8 = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      return (await P.api('save_file', { name: filename, b64: btoa(bin) })).path;
    }
    if (P.android && global.ZMSAndroid.saveBegin) {
      const A = global.ZMSAndroid;
      const b = JSON.parse(A.saveBegin(filename, blob.type || 'application/octet-stream'));
      if (b.status !== 'ok') throw new Error(b.message);
      const CH = 3 * 256 * 1024;
      for (let off = 0; off < blob.size; off += CH) {
        const u8 = new Uint8Array(await blob.slice(off, off + CH).arrayBuffer());
        let bin = '';
        for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        const r = JSON.parse(A.saveChunk(b.id, btoa(bin)));
        if (r.status !== 'ok') throw new Error(r.message);
      }
      const e = JSON.parse(A.saveEnd(b.id));
      if (e.status !== 'ok') throw new Error(e.message);
      return e.path;
    }
    if (P.ios) {
      const r = await fetch('/__save?name=' + encodeURIComponent(filename), { method: 'POST', body: blob });
      if (!r.ok) throw new Error('存檔失敗');
      return filename + '（已開啟分享選單）';
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    return filename;
  };

  /** 下載文字檔：電腦版存到「文件\資料助秘跨裝置同步剪貼簿」並在檔案總管顯示；其他版本照 saveBlob */
  P.saveText = async (text, filename, mime = 'text/csv') => {
    if (P.desktop) {
      const r = await P.api('save_file', { name: filename, text });
      return r.path;
    }
    const bom = /csv/.test(mime) ? '﻿' : '';
    return P.saveBlob(new Blob([bom + text], { type: mime + ';charset=utf-8' }), filename);
  };

  /** 開外部網址（手機 App 交給系統瀏覽器） */
  P.openUrl = (url) => {
    if (P.desktop) return P.api('native', { what: 'open_url', url }).catch(() => global.open(url, '_blank'));
    if (P.android && global.ZMSAndroid.openUrl) return global.ZMSAndroid.openUrl(url);
    if (P.ios && global.ZMSIOS.openUrl) return global.ZMSIOS.openUrl(url);
    return global.open(url, '_blank', 'noopener');
  };

  /** 電腦版：選檔（多選）→ 路徑清單；kind：any、image、backup */
  P.pickFiles = async (kind = 'any', multiple = true) => (P.desktop ? (await P.api('native', { what: 'pick_file', kind, multiple })) || [] : []);
  P.pickFolder = async (start) => (P.desktop ? (await P.api('native', { what: 'pick_folder', start: start || '' })) || '' : '');
  P.reveal = (path) => P.api('native', { what: 'reveal', path }).catch((e) => global.UI.toast(e.message, 'err'));
  P.openPath = (path) => P.api('native', { what: 'open_path', path }).catch((e) => global.UI.toast(e.message, 'err'));

  global.Platform = P;
})(window);
