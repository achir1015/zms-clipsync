/**
 * 本機核心（線上版、iPhone／iPad、Android）：和電腦版 /api/… 同樣的功能名稱與回傳格式，畫面程式不用改。
 * - 剪貼簿歷史、圖片、檔案、分類、範本、配對群組、裝置、紀錄都存在這台裝置的 IndexedDB。
 * - 瀏覽器不允許網頁在背景讀取剪貼簿，所以由使用者在首頁貼上或按「讀取剪貼簿」；收到別台的內容按一下就能複製。
 * - AI 助秘：直接從瀏覽器呼叫 Claude API（金鑰只存在這台裝置）或本機 Ollama。
 */
(function (g) {
  'use strict';
  const P = g.Platform;
  class BizError extends Error {}

  const pad = (n) => String(n).padStart(2, '0');
  const now = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };

  // ================================================================ IndexedDB
  const STORES = ['clips', 'templates', 'devices', 'transfers', 'ailog'];
  const DB = {
    _db: null,
    open() {
      if (this._db) return Promise.resolve(this._db);
      return new Promise((res, rej) => {
        const r = indexedDB.open('zms_clipsync', 1);
        r.onupgradeneeded = () => {
          const d = r.result;
          for (const s of STORES) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: 'id', autoIncrement: true });
          if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv', { keyPath: 'k' });
          if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs', { keyPath: 'k' });
        };
        r.onsuccess = () => { this._db = r.result; res(this._db); };
        r.onerror = () => rej(new Error('這台裝置不能使用本機資料庫（IndexedDB），可能是無痕模式'));
      });
    },
    async tx(store, mode, fn) {
      const d = await this.open();
      return new Promise((res, rej) => {
        const t = d.transaction(store, mode);
        const s = t.objectStore(store);
        let out;
        const r = fn(s);
        if (r) r.onsuccess = () => { out = r.result; };
        t.oncomplete = () => res(out);
        t.onerror = () => rej(t.error);
      });
    },
    all(store) { return this.tx(store, 'readonly', (s) => s.getAll()); },
    get(store, id) { return this.tx(store, 'readonly', (s) => s.get(id)); },
    put(store, obj) { return this.tx(store, 'readwrite', (s) => s.put(obj)); },
    del(store, id) { return this.tx(store, 'readwrite', (s) => s.delete(id)); },
    async kv(k, v) {
      if (v === undefined) { const r = await this.get('kv', k); return r ? r.v : undefined; }
      return this.put('kv', { k, v });
    },
  };

  // ================================================================ 設定與預設資料（和電腦版 cs/seed.py 一致）
  const DEFAULT_OPTIONS = { keep_days: 90, keep_max: 3000, capture_text: true, capture_image: true, capture_file: true, sensitive: 'mark', sync_max_mb: 30, sync_kinds: 'text,image,file', ai_provider: 'claude', ai_model: 'claude-opus-5-5', ollama_url: 'http://127.0.0.1:11434', ollama_model: 'qwen2.5:3b' };
  const DEFAULT_CATEGORIES = ['文書', '影音剪輯', '圖像素材', '程式碼', '網址', '創意靈感'];
  const DEFAULT_TEMPLATES = [
    ['公文結尾', '文書', '敬請  查照。\n\n此致\n○○○ 先生／女士\n\n{公司}\n{日期}'],
    ['會議通知', '文書', '主旨：會議通知\n時間：{日期} 上午 10:00\n地點：第一會議室\n請準時出席，謝謝。'],
    ['影片描述範本', '影音剪輯', '【主題】\n本集重點：\n1. \n2. \n3. \n\n#資料助秘 #教學'],
    ['SRT 字幕一句', '影音剪輯', '1\n00:00:01,000 --> 00:00:03,500\n字幕內容\n'],
    ['圖片授權註記', '圖像素材', '圖片來源：／授權：CC BY 4.0／使用日期：{日期}'],
    ['簽名檔', '文書', '{姓名}\n{公司}\n電話：(02) 0000-0000'],
  ];
  async function options() { return Object.assign({}, DEFAULT_OPTIONS, (await DB.kv('options')) || {}); }
  async function cats() { return (await DB.kv('categories')) || DEFAULT_CATEGORIES.slice(); }

  // ================================================================ 敏感資訊、分類（和 cs/core.py 同規則）
  function luhn(d) { let s = 0, alt = false; for (let i = d.length - 1; i >= 0; i--) { let x = +d[i]; if (alt) { x *= 2; if (x > 9) x -= 9; } s += x; alt = !alt; } return s % 10 === 0; }
  function isSensitive(text) {
    const t = String(text || '').slice(0, 20000);
    if (/\b(?:sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|hf_[A-Za-z0-9]{30,})/.test(t)) return true;
    if (/(?:密碼|password|passwd|pwd)\s*[:：=]\s*\S{4,}/i.test(t)) return true;
    if (/(?<![A-Za-z0-9])[A-Z][12]\d{8}(?!\d)/.test(t)) return true;
    for (const m of t.matchAll(/(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g)) { const d = m[0].replace(/\D/g, ''); if (d.length >= 13 && d.length <= 19 && luhn(d)) return true; }
    return false;
  }
  function mask(text) { const t = String(text || '').split(/\s+/).join(' ').trim(); return t.length <= 6 ? '•'.repeat(t.length) : t.slice(0, 2) + '•'.repeat(Math.min(16, t.length - 4)) + t.slice(-2); }
  function guessCategory(kind, text) {
    const t = String(text || '').trim();
    if (kind === 'image') return '圖像素材';
    if (kind === 'file') return /\.(mp4|mov|mkv|avi|wav|mp3|m4a|srt|ass)\b/i.test(t) ? '影音剪輯' : /\.(png|jpe?g|gif|webp|psd|svg|heic)\b/i.test(t) ? '圖像素材' : '文書';
    if (/^https?:\/\/\S+$/.test(t)) return '網址';
    if (/\d\d:\d\d:\d\d[,.]\d{3}\s*-->/.test(t)) return '影音剪輯';
    if (/(def |function |class |import |#include|=>|\{\s*\n|;\s*\n)/.test(t)) return '程式碼';
    return '';
  }
  async function sha1(kind, data) {
    const head = new TextEncoder().encode(kind);
    const body = data instanceof Uint8Array ? data : new TextEncoder().encode(String(data));
    const all = new Uint8Array(head.length + body.length); all.set(head); all.set(body, head.length);
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', all)), (x) => x.toString(16).padStart(2, '0')).join('');
  }
  const out = (r) => { const o = Object.assign({}, r); o.shared = false; o.uid = 'me'; if (o.sensitive && o.text != null) o.masked = mask(o.text); return o; };
  const strip = (r) => { const o = out(r); delete o.text; return o; };

  /** 存一筆：kind text／image／file；回傳 [id, 是否新的] */
  async function save(kind, o) {
    const opt = await options();
    let text = '', preview = '', size = 0, width = 0, height = 0, hash = '', bytes = null;
    if (kind === 'text') {
      text = String(o.text || '');
      if (!text.trim()) return null;
      preview = text.split(/\s+/).join(' ').trim().slice(0, 200); size = new TextEncoder().encode(text).length; hash = await sha1('t', text);
    } else if (kind === 'image') {
      bytes = o.image instanceof Uint8Array ? o.image : new Uint8Array(await o.image.arrayBuffer());
      if (!bytes.length) return null;
      try { const bm = await createImageBitmap(new Blob([bytes], { type: 'image/png' })); width = bm.width; height = bm.height; } catch (e) { /* 非圖片 */ }
      preview = '圖片 ' + width + '×' + height; size = bytes.length; hash = await sha1('i', bytes);
    } else {
      const parts = o.parts || [];
      if (!parts.length) return null;
      text = parts.map((p) => p[0]).join('\n'); size = parts.reduce((a, p) => a + p[1].length, 0);
      preview = ((parts.length > 1 ? parts.length + ' 個檔案：' : '檔案：') + parts.slice(0, 4).map((p) => p[0]).join('、')).slice(0, 200);
      hash = await sha1('f', text + '|' + size);
    }
    let sens = 0;
    if (kind === 'text' && opt.sensitive !== 'off' && isSensitive(text)) {
      if (opt.sensitive === 'skip') return null;
      sens = 1; preview = mask(preview).slice(0, 200);
    }
    const all = await DB.all('clips');
    const dup = all.find((r) => r.hash === hash);
    if (dup) { dup.created_at = now(); if (o.source && o.source !== '本機') { dup.source = o.source; dup.device_id = o.device_id || ''; } await DB.put('clips', dup); return [dup.id, false]; }
    const rec = { kind, text, preview, size, width, height, hash, source: o.source || '本機', device_id: o.device_id || '', app: o.app || '', category: o.category || guessCategory(kind, text),
      tags: o.tags || '', note: '', pinned: 0, fav: 0, sensitive: sens, sent: 0, use_count: 0, created_at: now(), used_at: null, demo: o.demo ? 1 : 0, files: kind === 'file' ? (o.parts || []).map((p) => ({ name: p[0], size: p[1].length })) : null };
    const id = await DB.put('clips', rec);
    if (kind === 'image') await DB.put('blobs', { k: 'c' + id, blob: new Blob([bytes], { type: 'image/png' }) });
    if (kind === 'file') for (const [n, b] of o.parts) await DB.put('blobs', { k: 'c' + id + '/' + n, blob: new Blob([b]) });
    cleanup().catch(() => 0);
    return [id, true];
  }
  async function removeClip(r) {
    await DB.del('clips', r.id);
    if (r.kind === 'image') await DB.del('blobs', 'c' + r.id);
    if (r.kind === 'file') for (const f of r.files || []) await DB.del('blobs', 'c' + r.id + '/' + f.name);
  }
  async function cleanup() {
    const o = await options();
    const all = (await DB.all('clips')).sort((a, b) => (b.created_at > a.created_at ? 1 : -1));
    const limit = new Date(Date.now() - (o.keep_days || 90) * 86400000);
    let n = 0;
    for (const r of all) {
      if (r.pinned || r.fav) continue;
      n++;
      if (n > (o.keep_max || 3000) || new Date(r.created_at.replace(' ', 'T')) < limit) await removeClip(r);
    }
  }
  const fire = (ev) => { if (g.App && g.App.dispatch) setTimeout(() => g.App.dispatch(ev), 0); };

  // ================================================================ AI
  async function blobB64(b) {
    const u8 = new Uint8Array(await b.arrayBuffer());
    let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  async function callClaude(key, model, req) {
    if (!key) throw new BizError('還沒有設定 Claude API 金鑰：請到「系統 → AI 設定」填入金鑰（只存在這台裝置），或改用本機免費的 Ollama。');
    model = model || 'claude-opus-5-5';
    const fb = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2'].includes(model);
    const body = { model, max_tokens: Math.max(256, Math.min(16000, +req.max_tokens || 4000)), system: req.system || '', messages: req.messages, output_config: { effort: req.effort || 'low' } };
    if (fb) body.fallbacks = 'default';
    const headers = { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' };
    if (fb) headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
    let r;
    try { r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers, body: JSON.stringify(body) }); } catch (e) { throw new BizError('連不上 Claude，請檢查網路'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const m = (j.error && j.error.message) || r.statusText;
      if (r.status === 401) throw new BizError('Claude API 金鑰不正確或已失效，請到「系統 → AI 設定」重新填寫。');
      if (r.status === 429) throw new BizError('AI 使用量暫時到上限了，請稍等一下再試。');
      if (/credit|billing/i.test(m)) throw new BizError('Claude API 帳戶的額度不足，請到 Claude Console 儲值，或改用本機免費的 Ollama。');
      throw new BizError('AI 回應錯誤：' + m);
    }
    if (j.stop_reason === 'refusal') throw new BizError('AI 婉拒處理這段內容，請換個說法或內容再試。');
    const text = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    return { text, model: j.model || model, usage: { in: (j.usage || {}).input_tokens || 0, out: (j.usage || {}).output_tokens || 0 } };
  }
  async function callOllama(url, model, req) {
    const msgs = [{ role: 'system', content: req.system || '' }];
    for (const m of req.messages) {
      if (typeof m.content === 'string') msgs.push({ role: m.role, content: m.content });
      else msgs.push({ role: m.role, content: m.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'), images: m.content.filter((b) => b.type === 'image').map((b) => b.source.data) });
    }
    let r;
    try { r = await fetch(String(url || DEFAULT_OPTIONS.ollama_url).replace(/\/$/, '') + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, messages: msgs, stream: false }) }); }
    catch (e) { throw new BizError('連不上本機 Ollama。請確認已安裝並啟動 Ollama；線上版還要讓 Ollama 允許這個網址（設定環境變數 OLLAMA_ORIGINS=*）。'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new BizError('Ollama 錯誤：' + (j.error || r.statusText));
    return { text: ((j.message || {}).content || '').trim(), model, usage: { in: j.prompt_eval_count || 0, out: j.eval_count || 0 } };
  }

  // ================================================================ 功能（名稱同電腦版 /api/…）
  const API = {
    async pref(b) {
      const p = (await DB.kv('pref')) || {};
      if (b && Object.keys(b).length) { Object.assign(p, b); await DB.kv('pref', p); }
      return p;
    },
    async company(b) {
      if (b && b.options) await DB.kv('options', Object.assign(await options(), b.options));
      if (b && b.name != null) await DB.kv('company', b.name);
      return { name: (await DB.kv('company')) || '', options: await options(), hotkeys: [], has_ai_key: !!(await DB.kv('ai_key')), data_dir: '這台裝置的瀏覽器資料' };
    },
    async stats() {
      const c = await DB.all('clips'), t = await DB.all('transfers');
      const today = now().slice(0, 10);
      return { total: c.length, today: c.filter((r) => r.created_at.startsWith(today)).length, pinned: c.filter((r) => r.pinned).length, images: c.filter((r) => r.kind === 'image').length,
        files: c.filter((r) => r.kind === 'file').length, sent: t.filter((r) => r.dir === 'out').length, received: t.filter((r) => r.dir === 'in').length,
        devices: (await DB.all('devices')).length, ai: (await DB.all('ailog')).length };
    },
    async clips(b) {
      let rows = await DB.all('clips');
      if (b.kind) rows = rows.filter((r) => r.kind === b.kind);
      if (b.category === '（未分類）') rows = rows.filter((r) => !r.category); else if (b.category) rows = rows.filter((r) => r.category === b.category);
      if (b.flag === 'shared') rows = [];
      else if (b.flag) rows = rows.filter((r) => r[b.flag]);
      if (b.source === 'local') rows = rows.filter((r) => !r.device_id); else if (b.source === 'remote') rows = rows.filter((r) => r.device_id);
      if (b.q) for (const w of String(b.q).split(/\s+/).filter(Boolean)) rows = rows.filter((r) => [r.text, r.preview, r.tags, r.note, r.app, r.source].some((x) => String(x || '').includes(w)));
      rows.sort((a, c) => (c.pinned - a.pinned) || (c.created_at > a.created_at ? 1 : c.created_at < a.created_at ? -1 : c.id - a.id));
      const off = +b.offset || 0, lim = +b.limit || 200;
      return { items: rows.slice(off, off + lim).map(b.text ? out : strip), total: rows.length };
    },
    async clip_get(b) {
      const r = await DB.get('clips', +b.id);
      if (!r) throw new BizError('找不到這筆剪貼簿（可能已被刪除）');
      const o = out(r);
      if (r.kind === 'file') { o.files = (r.files || []).map((f) => Object.assign({ exists: true }, f)); o.can_send = true; }
      return o;
    },
    async clip_update(b) {
      const r = await DB.get('clips', +b.id);
      if (!r) throw new BizError('找不到這筆剪貼簿');
      for (const k of ['pinned', 'fav', 'sensitive', 'category', 'tags', 'note']) if (b[k] != null) r[k] = typeof r[k] === 'number' ? (b[k] ? 1 : 0) : String(b[k]);
      if (b.text != null && r.kind === 'text') { r.text = String(b.text); r.preview = r.text.split(/\s+/).join(' ').trim().slice(0, 200); r.hash = await sha1('t', r.text); }
      if (b.sensitive != null && r.kind === 'text') r.preview = r.sensitive ? mask(r.text).slice(0, 200) : r.text.split(/\s+/).join(' ').trim().slice(0, 200);
      await DB.put('clips', r);
      return strip(r);
    },
    async clip_delete(b) { let n = 0; for (const id of b.ids || []) { const r = await DB.get('clips', +id); if (r) { await removeClip(r); n++; } } return { n }; },
    async clip_clear() { let n = 0; for (const r of await DB.all('clips')) if (!r.pinned) { await removeClip(r); n++; } return { n }; },
    async clip_add(b) {
      const r = await save('text', { text: b.text, source: b.source || '手動新增', category: b.category, tags: b.tags });
      if (!r) throw new BizError('內容是空白或被敏感資訊規則略過');
      const c = await DB.get('clips', r[0]);
      fire({ type: 'clip', id: r[0], new: r[1], kind: 'text', local: true, manual: true, sensitive: !!c.sensitive });
      return { id: r[0] };
    },
    /** iPhone／iPad App 讀到的剪貼簿（文字或 PNG base64）→ 存成一筆；和電腦版一樣會自動傳給已配對的裝置 */
    async clip_capture(b) {
      let r;
      if (b.kind === 'image' && b.png) {
        const bin = atob(b.png); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        r = await save('image', { image: u8, app: b.app || '' });
      } else r = await save('text', { text: b.text, app: b.app || '' });
      if (!r) return { id: 0 };
      const c = await DB.get('clips', r[0]);
      fire({ type: 'clip', id: r[0], new: r[1], kind: b.kind === 'image' ? 'image' : 'text', local: true, sensitive: !!c.sensitive });
      return { id: r[0], new: r[1] };
    },
    async clip_used(b) { const r = await DB.get('clips', +b.id); if (r) { r.use_count++; r.used_at = now(); await DB.put('clips', r); } return {}; },
    async text_copy(b) {
      let id = 0;
      if (b.save) { const r = await save('text', { text: b.text, source: b.source || 'AI 助秘', category: b.category }); id = r ? r[0] : 0; if (r) fire({ type: 'clip', id, kind: 'text', local: true }); }
      return { id };
    },
    async text_convert(b) {
      const t = String(b.text || '');
      if (b.mode === 't2s') return { text: g.t2s ? g.t2s(t) : t };
      return { text: g.s2t ? g.s2t(t) : t };
    },

    async categories() {
      const list = await cats(), rows = await DB.all('clips');
      return { items: list.map((name, i) => ({ id: i + 1, name, sort: i, n: rows.filter((r) => r.category === name).length })), none: rows.filter((r) => !r.category).length };
    },
    async category_save(b) {
      const name = String(b.name || '').trim().slice(0, 30);
      if (!name) throw new BizError('請輸入分類名稱');
      const list = await cats();
      if (b.old) {
        const i = list.indexOf(b.old); if (i >= 0) list[i] = name;
        for (const r of await DB.all('clips')) if (r.category === b.old) { r.category = name; await DB.put('clips', r); }
      } else if (!list.includes(name)) list.push(name);
      await DB.kv('categories', list);
      return {};
    },
    async category_delete(b) {
      await DB.kv('categories', (await cats()).filter((x) => x !== b.name));
      for (const r of await DB.all('clips')) if (r.category === b.name) { r.category = ''; await DB.put('clips', r); }
      return {};
    },

    async templates() { return (await DB.all('templates')).sort((a, b) => (a.sort - b.sort) || (a.id - b.id)); },
    async template_save(b) {
      if (!String(b.name || '').trim()) throw new BizError('請輸入範本名稱');
      const r = b.id ? (await DB.get('templates', +b.id)) || {} : { sort: 99, use_count: 0, created_at: now(), uid: 'me', demo: 0 };
      Object.assign(r, { name: String(b.name).slice(0, 60), body: b.body || '', category: b.category || '', shared: 0 });
      return { id: await DB.put('templates', r) };
    },
    async template_delete(b) { await DB.del('templates', +b.id); return {}; },
    async template_use(b) {
      const r = await DB.get('templates', +b.id);
      if (!r) throw new BizError('找不到範本');
      r.use_count = (r.use_count || 0) + 1; await DB.put('templates', r);
      const d = new Date();
      const rep = { '{日期}': now().slice(0, 10), '{民國日期}': (d.getFullYear() - 1911) + ' 年 ' + (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日', '{時間}': now().slice(11, 16),
        '{公司}': (await DB.kv('company')) || '（公司名稱）', '{姓名}': (await DB.kv('myname')) || '' };
      let text = r.body || '';
      for (const k of Object.keys(rep)) text = text.split(k).join(rep[k]);
      return { text };
    },

    async group() { return { group: (await DB.kv('group')) || null, devices: await API._devices() }; },
    async group_save(b) { const gr = { gid: b.gid, name: b.name, mode: b.mode, secret: b.secret, created_at: now() }; await DB.kv('group', gr); return { group: gr }; },
    async group_leave() { await DB.kv('group', null); return {}; },
    async _devices() { return (await DB.all('devices')).map((d) => Object.assign({}, d)).sort((a, b) => (String(b.last_seen) > String(a.last_seen) ? 1 : -1)); },
    async device_seen(b) {
      const all = await DB.all('devices');
      const d = all.find((x) => x.device_id === b.device_id) || { device_id: b.device_id, first_seen: now(), blocked: 0, demo: 0 };
      Object.assign(d, { name: b.name || d.name || '', platform: b.platform || d.platform || '', last_seen: now() });
      await DB.put('devices', d);
      return { blocked: !!d.blocked };
    },
    async device_update(b) {
      const d = (await DB.all('devices')).find((x) => x.device_id === b.device_id);
      if (!d) return {};
      if (b.remove) await DB.del('devices', d.id); else { d.blocked = b.blocked ? 1 : 0; await DB.put('devices', d); }
      return {};
    },
    async transfers() { return (await DB.all('transfers')).sort((a, b) => b.id - a.id).slice(0, 300); },
    async transfer_log(b) {
      await DB.put('transfers', { dir: b.dir || 'out', peer: b.peer || '', kind: b.kind || 'text', preview: String(b.preview || '').slice(0, 200), size: +b.size || 0, clip_id: +b.clip_id || 0, at: now(), demo: 0 });
      if (b.dir === 'out' && b.clip_id) { const r = await DB.get('clips', +b.clip_id); if (r) { r.sent = (r.sent || 0) + 1; await DB.put('clips', r); } }
      return {};
    },
    async clip_receive(b) { return receive(b, null); },

    async ai_settings(b) {
      if (b && Object.keys(b).length) {
        if ('key' in b) await DB.kv('ai_key', String(b.key || '').trim());
        const o = {}; for (const k of ['ai_provider', 'ai_model', 'ollama_url', 'ollama_model']) if (k in b) o[k] = b[k];
        if (Object.keys(o).length) await DB.kv('options', Object.assign(await options(), o));
      }
      const o = await options();
      let models = [];
      try { const r = await fetch(o.ollama_url.replace(/\/$/, '') + '/api/tags', { signal: AbortSignal.timeout(1500) }); models = ((await r.json()).models || []).map((m) => m.name); } catch (e) { /* 沒裝 Ollama */ }
      return { provider: o.ai_provider, model: o.ai_model, ollama_url: o.ollama_url, ollama_model: o.ollama_model, has_key: !!(await DB.kv('ai_key')), ollama_models: models };
    },
    async ai_run(b) {
      const o = await options();
      const req = Object.assign({}, b.req || {});
      const imgs = (b.images || []).slice(0, 5);
      if (imgs.length) {
        const blocks = [];
        for (const id of imgs) { const x = await DB.get('blobs', 'c' + id); if (x) blocks.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: await blobB64(x.blob) } }); }
        const msgs = (req.messages || []).slice();
        const last = msgs[msgs.length - 1];
        if (last && blocks.length) msgs[msgs.length - 1] = Object.assign({}, last, { content: blocks.concat(typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content) });
        req.messages = msgs;
      }
      const provider = b.provider || o.ai_provider || 'claude';
      const res = provider === 'ollama' ? await callOllama(o.ollama_url, o.ollama_model, req) : await callClaude(await DB.kv('ai_key'), o.ai_model, req);
      const input = JSON.stringify((req.messages || []).map((m) => (typeof m.content === 'string' ? m.content : '(含圖片)'))).slice(0, 300);
      await DB.put('ailog', { action: b.action || '', provider, model: res.model, input, output: res.text, tokens_in: res.usage.in, tokens_out: res.usage.out, at: now().slice(0, 16), demo: 0 });
      return Object.assign(res, { provider });
    },
    async ai_history() { return (await DB.all('ailog')).sort((a, b) => b.id - a.id).slice(0, 100); },

    async demo_make() {
      const texts = [
        ['文書', '本公司 115 年度員工旅遊訂於 5 月 16 日（星期六）舉行，地點為花蓮太魯閣，請各部門於 4 月 30 日前回報參加人數。'],
        ['文書', '會議記錄\n1. 第二季營收目標 1,200 萬元，業務部負責追蹤。\n2. 新進人員教育訓練改為線上課程。\n3. 下次會議：6 月 3 日下午 2 點。'],
        ['影音剪輯', '1\n00:00:01,000 --> 00:00:04,200\n歡迎收看資料助秘教學影片\n\n2\n00:00:04,300 --> 00:00:08,000\n今天要介紹跨裝置同步剪貼簿'],
        ['圖像素材', '封面配色：主色 #1E5BB8（資料助秘藍）、輔色 #F7B500（亮黃）、背景 #F4F8FD；字體思源黑體 Bold 72pt'],
        ['程式碼', 'def greet(name):\n    return f"你好，{name}！"\n\nprint(greet("小柯"))'],
        ['網址', 'https://github.com/achir1015/zms-clipsync'],
        ['創意靈感', '影片點子：用「一天的剪貼簿」說故事——早上在手機複製的地址，中午在電腦貼到出差單，下午傳到 iPad 給客戶簽名。'],
        ['', 'AI 摘要練習：資料助秘跨裝置同步剪貼簿可以在 Windows、Mac、iPhone、iPad、Android 與線上版之間互傳文字、圖片與檔案，配對時使用六碼隨機或固定碼認證，資料在裝置之間直接傳送並以 AES-GCM 加密。'],
        ['', '信用卡號：4111 1111 1111 1111（測試用卡號，示範敏感資訊會被自動遮住）'],
      ];
      let n = 0;
      for (const [c, t] of texts) { if (await save('text', { text: t, category: c, app: '虛擬範例', demo: true })) n++; }
      for (const [title, color] of [['資料助秘 封面草稿', '#1E5BB8'], ['影片縮圖 範例', '#C2410C']]) {
        const cv = document.createElement('canvas'); cv.width = 640; cv.height = 360;
        const x = cv.getContext('2d'); x.fillStyle = color; x.fillRect(0, 0, 640, 360); x.fillStyle = '#fff'; x.fillRect(30, 240, 580, 90);
        x.fillStyle = color; x.font = 'bold 40px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(title, 320, 285);
        const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
        if (await save('image', { image: blob, category: '圖像素材', app: '虛擬範例', demo: true })) n++;
      }
      if (await save('file', { parts: [['企劃書草稿.txt', new TextEncoder().encode('資料助秘 企劃書草稿\n一、目標\n二、時程\n三、預算')]], app: '虛擬範例', demo: true })) n++;
      const devs = [['demo-iphone-01', '小美的 iPhone 15', 'iPhone'], ['demo-mac-01', '設計部 MacBook Pro', 'Mac'], ['demo-ipad-01', '會議室 iPad', 'iPad'], ['demo-android-01', '業務 Android 手機', 'Android']];
      const have = await DB.all('devices');
      for (const [id, name, plat] of devs) if (!have.some((d) => d.device_id === id)) await DB.put('devices', { device_id: id, name, platform: plat, first_seen: now(), last_seen: now().slice(0, 16), blocked: 0, demo: 1 });
      await DB.put('transfers', { dir: 'in', peer: '小美的 iPhone 15', kind: 'text', preview: '客戶地址 台北市中正區重慶南路一段 122 號', size: 60, clip_id: 0, at: now(), demo: 1 });
      await DB.put('transfers', { dir: 'out', peer: '設計部 MacBook Pro', kind: 'image', preview: '圖片 640×360', size: 30000, clip_id: 0, at: now(), demo: 1 });
      fire({ type: 'reload' });
      return { clips: n, users: [], password: '', devices: devs.length };
    },
    async demo_clear() {
      let clips = 0;
      for (const r of await DB.all('clips')) if (r.demo) { await removeClip(r); clips++; }
      for (const s of ['devices', 'transfers']) for (const r of await DB.all(s)) if (r.demo) await DB.del(s, r.id);
      fire({ type: 'reload' });
      return { clips, users: 0 };
    },
    async backup() {
      const clips = await DB.all('clips');
      const blobs = {};
      for (const b of await DB.all('blobs')) blobs[b.k] = await blobB64(b.blob);
      const data = { app: 'zms-clipsync', version: g.CS_VERSION, at: now(), clips, blobs, templates: await DB.all('templates'), devices: await DB.all('devices'), transfers: await DB.all('transfers'),
        ailog: await DB.all('ailog'), options: await options(), categories: await cats(), pref: await API.pref(), group: await DB.kv('group'), company: await DB.kv('company') };
      const path = await P.saveText(JSON.stringify(data), '剪貼簿備份_' + now().slice(0, 10) + '.json', 'application/json');
      return { paths: [path] };
    },
    async restore(b) {
      const d = JSON.parse(await b.file.text());
      if (d.app !== 'zms-clipsync') throw new BizError('這不是資料助秘跨裝置同步剪貼簿的備份檔');
      for (const s of STORES) { for (const r of await DB.all(s)) await DB.del(s, r.id); }
      for (const s of ['clips', 'templates', 'devices', 'transfers', 'ailog']) for (const r of d[s] || []) await DB.put(s, r);
      for (const r of await DB.all('blobs')) await DB.del('blobs', r.k);
      for (const k of Object.keys(d.blobs || {})) {
        const bin = atob(d.blobs[k]); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        await DB.put('blobs', { k, blob: new Blob([u8], { type: k.includes('/') ? '' : 'image/png' }) });
      }
      for (const k of ['options', 'categories', 'pref', 'group', 'company']) await DB.kv(k, d[k] == null ? null : d[k]);
      return {};
    },
  };

  /** 別台傳來的內容（文字或圖片／檔案的位元組） */
  async function receive(meta, payload) {
    const dev = String(meta.device_id || '');
    if (dev) { const d = (await DB.all('devices')).find((x) => x.device_id === dev); if (d && d.blocked) throw new BizError('這台裝置已被封鎖'); }
    const kind = meta.kind || 'text';
    const allowed = String((await options()).sync_kinds || '').split(',');
    if (!allowed.includes(kind)) throw new BizError('設定不接收這一類（' + kind + '）');
    const src = String(meta.from || '其他裝置').slice(0, 60);
    let r;
    if (kind === 'text') r = await save('text', { text: meta.text, source: src, device_id: dev, app: meta.app, category: meta.category });
    else if (kind === 'image') r = await save('image', { image: payload || new Uint8Array(), source: src, device_id: dev, app: meta.app, category: meta.category });
    else {
      const parts = []; let off = 0;
      for (const f of meta.files || []) { const n = +f.size || 0; parts.push([f.name || '檔案', (payload || new Uint8Array()).slice(off, off + n)]); off += n; }
      r = await save('file', { parts, source: src, device_id: dev, app: meta.app, category: meta.category });
    }
    if (!r) throw new BizError('內容是空白');
    await API.transfer_log({ dir: 'in', peer: src, kind, preview: (meta.text || meta.preview || ''), size: payload ? payload.length : new TextEncoder().encode(meta.text || '').length, clip_id: r[0] });
    let applied = false;
    const NP = g.Platform;
    if (meta.apply && NP && NP.native && (kind === 'text' || kind === 'image')) {        // iPhone／iPad App：原生剪貼簿，不必先按按鈕、圖片也可以
      try { if (kind === 'text') await NP.nativeWriteText(meta.text || ''); else await NP.nativeWriteImage(await g.LocalCore.blob(r[0])); applied = true; } catch (e) { /* 略過 */ }
    } else if (meta.apply && kind === 'text' && document.hasFocus()) { try { await navigator.clipboard.writeText(meta.text || ''); applied = true; } catch (e) { /* 瀏覽器要使用者剛按過按鈕才允許 */ } }
    fire({ type: 'clip', id: r[0], new: r[1], kind, local: false, source: src, applied });
    if (!applied && g.UI) g.UI.toast('📥 收到 ' + src + ' 傳來的' + ({ text: '文字', image: '圖片', file: '檔案' }[kind] || '') + '，到「剪貼簿歷史」按「複製」即可使用', 'ok');
    return { id: r[0], applied };
  }

  g.LocalCore = {
    async call(name, body) {
      const fn = API[name];
      if (!fn || name.startsWith('_')) throw new Error('這個功能只有電腦版才有');
      return fn(body || {});
    },
    async blob(id, f) {
      const r = await DB.get('clips', +id);
      if (!r) throw new Error('讀不到內容（可能已被刪除）');
      const k = r.kind === 'image' ? 'c' + id : 'c' + id + '/' + (f || ((r.files || [])[0] || {}).name);
      const x = await DB.get('blobs', k);
      if (!x) throw new Error('讀不到內容（可能已被刪除）');
      return x.blob;
    },
    receive,
    isSensitive, mask,
    async start() {
      await DB.open();
      if (!(await DB.kv('seeded'))) {
        let i = 0;
        for (const [name, category, body] of DEFAULT_TEMPLATES) await DB.put('templates', { uid: '', name, category, body, shared: 1, sort: i++, use_count: 0, created_at: now(), demo: 0 });
        await DB.kv('categories', DEFAULT_CATEGORIES.slice());
        await DB.kv('seeded', 1);
      }
      cleanup().catch(() => 0);
      // 這台裝置的使用者權限（線上版／手機版是自己用，全部開放）
      P.user = P.user || { uid: 'me', name: '我', perms: { CLIP: 2, SYNC: 2, AI: 2, SYS: 2 }, is_admin: 1 };
    },
  };
})(window);
