/* 多機互傳引擎：同一個「配對群組」裡的裝置（Windows、Mac、iPhone、iPad、Android、線上版）互傳剪貼簿與歷史紀錄。
 *
 * 配對（兩種認證方式）
 *  - 隨機六碼：一台按「產生配對碼」顯示 6 位數字（10 分鐘內有效、用過即換），另一台輸入同一組數字。
 *    連上後先做挑戰：邀請端出亂數題目，加入端要回 SHA-256(六碼｜題目) 才通過；錯 5 次這組碼作廢。
 *    通過後，邀請端用「六碼＋題目」導出的金鑰加密，把群組金鑰交給加入端 → 之後兩台自動重新連線，不用再輸入。
 *  - 固定碼：自己設定一組至少 6 個字的碼，每台輸入同一組就自動加入同一個群組（適合自己的幾台裝置長期使用）。
 *
 * 連線：WebRTC（PeerJS）。配對伺服器只負責牽線，資料直接在裝置之間傳；
 *  群組裡第一台上線的裝置當「主機」，其他裝置連到它，它負責轉送（主機離線時，其他裝置自動接手當主機）。
 *  每台連上主機時互相驗證（雙方都要證明知道群組金鑰），內容一律用群組金鑰導出的 AES-GCM 加密。
 */
(function (global) {
  'use strict';
  const P = global.Platform;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const CH = 60 * 1024;                     // 每段大小（Safari 的 WebRTC 單筆上限比較小）
  const INVITE_MIN = 10;
  const S = {
    state: 'off',          // off 未配對、connecting 連線中、hub 主機、member 已連上、error 連不上、sim 只有虛擬裝置
    error: '',
    group: null,           // { gid, name, mode, secret }
    peers: new Map(),      // 裝置代號 → { id, name, platform, online, virtual }
    logs: [],
    opts: { auto: true, apply: true, text: true, image: true, file: true, maxMB: 30, name: '' },
    invite: null,          // { code, expires, fails }
    sim: null,
  };
  const L = new Set();
  S.on = (fn) => { L.add(fn); return () => L.delete(fn); };
  function emit(type, data) { L.forEach((fn) => { try { fn(type, data); } catch (e) { console.error(e); } }); }
  function log(text, cls) {
    S.logs.unshift({ at: new Date().toLocaleTimeString('zh-TW', { hour12: false }), text, cls: cls || '' });
    S.logs.length = Math.min(S.logs.length, 200);
    emit('log');
  }
  function setState(st, err) { S.state = st; S.error = err || ''; emit('state'); }

  // ================================================================ 小工具
  async function sha(s) {
    const b = await crypto.subtle.digest('SHA-256', typeof s === 'string' ? enc.encode(s) : s);
    return Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
  }
  function randHex(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a, (x) => x.toString(16).padStart(2, '0')).join(''); }
  function rand6() { const a = new Uint32Array(1); crypto.getRandomValues(a); return String(a[0] % 1000000).padStart(6, '0'); }
  const norm = (c) => String(c || '').trim().toUpperCase().replace(/\s+/g, '');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function aesKey(secret, salt) {
    const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: enc.encode(salt), iterations: 60000, hash: 'SHA-256' }, base,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function seal(key, bytes) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
    const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
    return out;
  }
  async function open(key, bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, key, u.slice(12)));
  }
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  // 訊框：[0]＝明文 JSON（只用在認證）；[1]＝加密 JSON；[2]＝內容分段 [tid 8 bytes][序號 4 bytes][資料]
  function frame(type, body) { const u = new Uint8Array(1 + body.length); u[0] = type; u.set(body, 1); return u.buffer; }
  const plain = (o) => frame(0, enc.encode(JSON.stringify(o)));

  function me() {
    return { id: P.deviceId, name: S.opts.name || defaultName(), platform: P.platformName() };
  }
  function defaultName() {
    const p = P.platformName();
    const who = P.user && P.user.name ? '（' + P.user.name + '）' : '';
    return ({ Windows: 'Windows 電腦', Mac: 'Mac 電腦', iPhone: 'iPhone', iPad: 'iPad', Android: 'Android 手機', 線上版: '線上版瀏覽器' }[p] || p) + who;
  }

  // ================================================================ 儲存（電腦版：資料庫；線上版／手機：這台裝置）
  async function loadGroup() {
    const r = await P.get('group');
    return r && r.group && r.group.secret ? r.group : null;
  }
  async function saveGroup(g) { await P.api('group_save', g); S.group = g; emit('group'); }
  async function loadOpts() {
    try { const p = await P.get('pref'); if (p && p.sync) Object.assign(S.opts, p.sync); } catch (e) { /* 用預設 */ }
  }
  S.saveOpts = async (patch) => {
    Object.assign(S.opts, patch || {});
    await P.api('pref', { sync: S.opts }).catch(() => 0);
    emit('opts');
    if (patch && 'name' in patch && S.state !== 'off') S.reconnect();
  };

  // ================================================================ 連線
  let peer = null, hubConn = null, key = null, hubId = '', gen = 0, retryMs = 2000;
  const members = new Map();            // 主機用：conn.peer → { conn, dev, authed }

  function Peer() { return global.Peer || (global.peerjs && global.peerjs.Peer); }
  function openPeer(id) {
    return new Promise((resolve, reject) => {
      const PeerCls = Peer();
      if (!PeerCls) return reject(new Error('互傳元件載入失敗，請重新開啟程式'));
      if (!global.RTCPeerConnection) return reject(new Error('這台裝置不支援直接傳送（WebRTC）'));
      const p = id ? new PeerCls(id, { debug: 0 }) : new PeerCls({ debug: 0 });
      let ok = false;
      const t = setTimeout(() => { if (!ok) { p.destroy(); reject(Object.assign(new Error('連不上配對伺服器，請確認網路'), { type: 'network' })); } }, 15000);
      p.on('open', () => { ok = true; clearTimeout(t); resolve(p); });
      p.on('error', (e) => { if (!ok) { clearTimeout(t); p.destroy(); reject(e); } });
    });
  }
  function errText(e) {
    const t = e && e.type;
    if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') return '連不上配對伺服器，請確認這台裝置有連上網路';
    if (t === 'browser-incompatible') return '這台裝置不支援直接傳送（WebRTC）';
    if (t === 'peer-unavailable') return '找不到對方';
    return (e && e.message) || String(e);
  }

  S.start = async function () {
    await loadOpts();
    S.group = await loadGroup().catch(() => null);
    emit('group');
    if (S.group) S.reconnect();
  };

  S.stop = function () {
    gen++;
    if (peer) { try { peer.destroy(); } catch (e) { /* */ } }
    peer = null; hubConn = null; members.clear();
    S.peers.forEach((p) => { if (!p.virtual) p.online = false; });
    emit('roster');
  };

  S.reconnect = async function () {
    S.stop();
    if (!S.group) { setState(S.sim ? 'sim' : 'off'); return; }
    const my = gen;
    setState('connecting');
    key = await aesKey(S.group.secret, 'zmsclip-data|' + S.group.gid);
    hubId = 'zmsclip-' + (await sha('hub|' + S.group.secret)).slice(0, 32);
    try {
      peer = await openPeer(hubId);
      if (my !== gen) { peer.destroy(); return; }
      becomeHub(my);
    } catch (e) {
      if (my !== gen) return;
      if (e && e.type === 'unavailable-id') return joinHub(my);       // 已經有主機 → 連過去
      log('⚠ ' + errText(e), 'bad');
      setState('error', errText(e));
      retry(my);
    }
  };
  function retry(my) {
    const ms = retryMs + Math.random() * 1500;
    retryMs = Math.min(30000, retryMs * 1.6);
    setTimeout(() => { if (my === gen && S.group) S.reconnect(); }, ms);
  }
  function watchPeer(my) {
    peer.on('disconnected', () => { if (my === gen && peer && !peer.destroyed) setTimeout(() => { try { if (my === gen && !peer.destroyed) peer.reconnect(); } catch (e) { /* */ } }, 1500); });
    peer.on('error', (e) => {
      if (my !== gen) return;
      if (e.type === 'peer-unavailable') return;     // 由各自的流程處理
      log('⚠ 連線問題：' + errText(e), 'bad');
    });
  }

  // ---------------------------------------------------------------- 主機
  function becomeHub(my) {
    retryMs = 2000;
    watchPeer(my);
    setState('hub');
    log('✅ 已上線（這台是群組主機，其他裝置會連到這裡）', 'ok');
    peer.on('connection', (conn) => {
      if (conn.metadata && conn.metadata.invite) { conn.close(); return; }
      const m = { conn, dev: null, authed: false, nonce: randHex(16) };
      members.set(conn.peer, m);
      conn.on('open', () => conn.send(plain({ t: 'chal', nonce: m.nonce, hub: me() })));
      queue(conn, async (u8) => {
        if (!m.authed) return hubAuth(m, u8, my);
        await hubRoute(m, u8);
      });
      conn.on('close', () => {
        members.delete(conn.peer);
        if (m.dev) { const p = S.peers.get(m.dev.id); if (p) p.online = false; log('⚪ ' + m.dev.name + ' 離線'); broadcastRoster(); }
      });
    });
    rosterChanged();
  }
  async function hubAuth(m, u8, my) {
    if (u8[0] !== 0) return m.conn.close();
    const o = JSON.parse(dec.decode(u8.subarray(1)));
    if (o.t !== 'auth') return;
    const want = await sha(S.group.secret + '|' + m.nonce + '|m');
    if (o.proof !== want || !o.dev || !o.dev.id) { m.conn.send(plain({ t: 'deny' })); setTimeout(() => m.conn.close(), 300); return; }
    if (my !== gen) return;
    m.authed = true; m.dev = o.dev;
    m.conn.send(plain({ t: 'ok', proof: await sha(S.group.secret + '|' + o.nonce + '|h') }));
    S.peers.set(o.dev.id, Object.assign({}, o.dev, { online: true }));
    log('🟢 ' + o.dev.name + ' 已連上', 'ok');
    devSeen(o.dev);
    broadcastRoster();
  }
  async function hubRoute(m, u8) {
    if (u8[0] === 1) {
      const msg = JSON.parse(dec.decode(await open(key, u8.subarray(1))));
      if (msg.tid && msg.to) tidRoute.set(msg.tid, msg.to);
      if (msg.to && msg.to !== P.deviceId) return forward(u8, msg.to, m.conn.peer);
      if (!msg.to) forward(u8, null, m.conn.peer);
      return handle(msg);
    }
    if (u8[0] === 2) {
      const tid = tidOf(u8);
      const to = tidRoute.get(tid);
      if (to && to !== P.deviceId) return forward(u8, to, m.conn.peer);
      if (!to) forward(u8, null, m.conn.peer);
      return chunk(u8);
    }
  }
  const tidRoute = new Map();
  function forward(u8, to, except) {
    members.forEach((x, pid) => {
      if (!x.authed || pid === except || !x.conn.open) return;
      if (to && (!x.dev || x.dev.id !== to)) return;
      x.conn.send(u8.buffer.byteLength === u8.length ? u8.buffer : u8.slice().buffer);
    });
  }
  async function broadcastRoster() {
    const list = [me()].concat([...members.values()].filter((x) => x.authed).map((x) => x.dev));
    const body = await seal(key, enc.encode(JSON.stringify({ t: 'roster', devices: list })));
    members.forEach((x) => { if (x.authed && x.conn.open) x.conn.send(frame(1, body)); });
    rosterChanged();
  }

  // ---------------------------------------------------------------- 成員
  async function joinHub(my) {
    try {
      peer = await openPeer(null);
    } catch (e) {
      if (my !== gen) return;
      setState('error', errText(e)); log('⚠ ' + errText(e), 'bad'); return retry(my);
    }
    if (my !== gen) { peer.destroy(); return; }
    watchPeer(my);
    const conn = peer.connect(hubId, { serialization: 'raw', reliable: true });
    const nonce = randHex(16);
    let authed = false;
    const failT = setTimeout(() => { if (!authed && my === gen) { log('⚠ 主機沒有回應，重新連線…'); S.reconnect(); } }, 15000);
    peer.on('error', (e) => { if (my === gen && e.type === 'peer-unavailable') { clearTimeout(failT); setTimeout(() => my === gen && S.reconnect(), 1500 + Math.random() * 2500); } });
    queue(conn, async (u8) => {
      if (!authed) {
        if (u8[0] !== 0) return;
        const o = JSON.parse(dec.decode(u8.subarray(1)));
        if (o.t === 'chal') {
          conn.send(plain({ t: 'auth', proof: await sha(S.group.secret + '|' + o.nonce + '|m'), nonce, dev: me() }));
        } else if (o.t === 'ok') {
          if (o.proof !== await sha(S.group.secret + '|' + nonce + '|h')) { log('⚠ 主機驗證失敗，已中斷', 'bad'); conn.close(); return; }
          authed = true; clearTimeout(failT); retryMs = 2000;
          hubConn = conn;
          setState('member');
          log('✅ 已連上群組', 'ok');
        } else if (o.t === 'deny') {
          clearTimeout(failT);
          setState('error', '主機拒絕連線（群組金鑰不同）。請重新配對。');
          log('⛔ 主機拒絕連線，請重新配對', 'bad');
        }
        return;
      }
      if (u8[0] === 1) return handle(JSON.parse(dec.decode(await open(key, u8.subarray(1)))));
      if (u8[0] === 2) return chunk(u8);
    });
    conn.on('close', () => {
      if (my !== gen) return;
      hubConn = null;
      S.peers.forEach((p) => { if (!p.virtual) p.online = false; });
      rosterChanged();
      log('⚪ 和主機的連線中斷，重新連線…');
      setState('connecting');
      setTimeout(() => my === gen && S.reconnect(), 800 + Math.random() * 2500);   // 主機若已離線，搶著當新主機
    });
  }

  // 依序處理每個連線收到的資料（Blob 轉換是非同步的，要排隊才不會亂序）
  function queue(conn, fn) {
    let chain = Promise.resolve();
    conn.on('data', (d) => {
      chain = chain.then(async () => {
        const buf = d instanceof ArrayBuffer ? d : (d && d.arrayBuffer ? await d.arrayBuffer() : (d && d.buffer ? d.buffer : null));
        if (!buf) return;
        await fn(new Uint8Array(buf));
      }).catch((e) => console.warn('互傳資料處理失敗', e));
    });
  }

  // ================================================================ 名單
  function rosterChanged() { emit('roster'); updateBadge(); }
  S.onlineCount = () => [...S.peers.values()].filter((p) => p.online).length;
  function devSeen(d) { if (!d.virtual) P.api('device_seen', { device_id: d.id, name: d.name, platform: d.platform }).catch(() => 0); }
  function updateBadge() {
    const b = document.getElementById('syncBadge');
    if (!b) return;
    const n = S.onlineCount();
    const map = { off: ['', '未配對'], connecting: ['warn', '連線中…'], error: ['bad', '連不上'], hub: ['ok', '已上線'], member: ['ok', '已上線'], sim: ['warn', '虛擬練習'] };
    const [cls, txt] = map[S.state] || ['', S.state];
    b.innerHTML = '';
    b.append(global.UI.h('i', { class: 'dot ' + cls }), global.UI.h('span', {}, txt + (n ? '・' + n + ' 台' : '')));
  }
  S.on((t) => { if (t === 'state') updateBadge(); });

  // ================================================================ 送出
  async function sendMsg(msg, payload) {
    const tid = payload ? randHex(8) : '';
    if (tid) msg.tid = tid;
    let ct = null;
    if (payload) { ct = await seal(key, payload); msg.clen = ct.length; }
    const body = frame(1, await seal(key, enc.encode(JSON.stringify(msg))));
    const targets = S.state === 'hub' ? [...members.values()].filter((x) => x.authed && x.conn.open && (!msg.to || x.dev.id === msg.to)).map((x) => x.conn)
      : (hubConn && hubConn.open ? [hubConn] : []);
    if (!targets.length) throw new Error('目前沒有連上其他裝置');
    for (const c of targets) c.send(body);
    if (ct) {
      const tb = hex8(tid);
      for (let off = 0, i = 0; off < ct.length; off += CH, i++) {
        const piece = ct.subarray(off, off + CH);
        const u = new Uint8Array(13 + piece.length);
        u[0] = 2; u.set(tb, 1); new DataView(u.buffer).setUint32(9, i); u.set(piece, 13);
        for (const c of targets) {
          const dc = c.dataChannel;
          while (dc && dc.bufferedAmount > 4 * (1 << 20)) await new Promise((r) => { dc.bufferedAmountLowThreshold = 1 << 20; dc.onbufferedamountlow = r; setTimeout(r, 200); });
          if (!c.open) throw new Error('傳送中連線中斷');
          c.send(u.buffer);
        }
      }
    }
  }
  function hex8(h) { const u = new Uint8Array(8); for (let i = 0; i < 8; i++) u[i] = parseInt(h.substr(i * 2, 2), 16); return u; }
  function tidOf(u8) { return Array.from(u8.subarray(1, 9), (x) => x.toString(16).padStart(2, '0')).join(''); }

  const realConnected = () => (S.state === 'hub' && [...members.values()].some((x) => x.authed)) || (S.state === 'member' && !!hubConn && hubConn.open);
  S.connected = () => realConnected() || !!S.sim;

  /** 把一筆歷史送出去：to＝裝置代號（空白＝群組裡所有裝置）；reason：auto 自動同步、send 手動、pull 對方要的 */
  S.sendClip = async function (id, to, reason) {
    const c = await P.api('clip_get', { id });
    const kindOk = S.opts[c.kind] !== false;
    if (reason === 'auto' && (!kindOk || c.sensitive)) return false;
    if (c.kind === 'file' && P.desktop && c.can_send === false) throw new Error('這筆檔案太大，沒有存副本，不能傳送（可在系統設定調高「檔案存副本上限」）');
    let payload = null;
    const meta = { files: [], app: c.app || '', category: c.category || '' };
    if (c.kind === 'image') payload = new Uint8Array(await (await P.mediaBlob(id)).arrayBuffer());
    if (c.kind === 'file') {
      const parts = [];
      for (const f of c.files || []) {
        const b = new Uint8Array(await (await P.mediaBlob(id, f.name)).arrayBuffer());
        parts.push(b); meta.files.push({ name: f.name, size: b.length });
      }
      const total = parts.reduce((a, b) => a + b.length, 0);
      payload = new Uint8Array(total);
      let off = 0; for (const b of parts) { payload.set(b, off); off += b.length; }
    }
    const size = payload ? payload.length : enc.encode(c.text || '').length;
    if (size > (Number(S.opts.maxMB) || 30) * 1048576) {
      if (reason === 'auto') { log('⏭ 「' + (c.preview || '').slice(0, 20) + '」超過 ' + S.opts.maxMB + ' MB，沒有自動傳送'); return false; }
      throw new Error('超過單筆上限 ' + S.opts.maxMB + ' MB');
    }
    const msg = { t: 'clip', from: me(), to: to || '', kind: c.kind, text: c.kind === 'text' ? c.text : (c.text || ''), preview: c.preview || '', meta, size, reason: reason || 'send' };
    const targetName = to ? ((S.peers.get(to) || {}).name || '對方') : '群組所有裝置';
    const toSim = !!S.sim && (!to || to === S.sim.id);
    const toReal = (!to || !S.sim || to !== S.sim.id) && realConnected();
    if (!toSim && !toReal) throw new Error('目前沒有連上其他裝置');
    if (toReal) await sendMsg(msg, payload);
    if (toSim) simReceive(msg);
    P.api('transfer_log', { dir: 'out', peer: targetName, kind: c.kind, preview: c.preview, size, clip_id: id }).catch(() => 0);
    log('📤 ' + F_KIND(c.kind) + ' 「' + (c.preview || '').slice(0, 24) + '」→ ' + targetName + (reason === 'auto' ? '（自動同步）' : ''));
    return true;
  };
  const F_KIND = (k) => ({ text: '📝', image: '🖼', file: '📎' }[k] || '');

  /** 請對方列出歷史（最近 60 筆）→ 結果用 'hist' 事件通知畫面 */
  S.requestHistory = async (to, q) => { const rid = randHex(6); await sendMsg({ t: 'hist_req', rid, from: me(), to, q: q || '' }); return rid; };
  S.pull = (to, ids) => sendMsg({ t: 'pull', from: me(), to, ids });

  // ================================================================ 收到
  const incoming = new Map();             // tid → { msg, parts:[], got }
  async function handle(msg) {
    if (msg.t === 'roster') {
      const ids = new Set();
      for (const d of msg.devices || []) {
        if (d.id === P.deviceId) continue;
        ids.add(d.id);
        const was = S.peers.get(d.id);
        S.peers.set(d.id, Object.assign({}, d, { online: true }));
        if (!was || !was.online) { log('🟢 ' + d.name + ' 在線上', 'ok'); devSeen(d); }
      }
      S.peers.forEach((p, id) => { if (!p.virtual && !ids.has(id)) p.online = false; });
      return rosterChanged();
    }
    if (msg.t === 'clip') {
      if (msg.tid) { incoming.set(msg.tid, { msg, parts: [], got: 0 }); return; }
      return receiveClip(msg, null);
    }
    if (msg.t === 'hist_req') {
      const r = await P.api('clips', { limit: 60, q: msg.q || '' });
      const items = r.items.filter((x) => !x.sensitive).map((x) => ({ id: x.id, kind: x.kind, preview: x.preview, size: x.size, created_at: x.created_at, source: x.source, category: x.category }));
      return sendMsg({ t: 'hist', rid: msg.rid, from: me(), to: msg.from.id, items });
    }
    if (msg.t === 'hist') return emit('hist', msg);
    if (msg.t === 'pull') {
      log('📨 ' + msg.from.name + ' 要了 ' + msg.ids.length + ' 筆歷史');
      for (const id of msg.ids.slice(0, 30)) { try { await S.sendClip(id, msg.from.id, 'pull'); } catch (e) { log('⚠ ' + e.message, 'bad'); } }
    }
  }
  async function chunk(u8) {
    const tid = tidOf(u8);
    const x = incoming.get(tid);
    if (!x) return;
    x.parts.push(u8.slice(13));
    x.got += u8.length - 13;
    if (x.got >= x.msg.clen) {
      incoming.delete(tid);
      const all = new Uint8Array(x.got);
      let off = 0; for (const p of x.parts) { all.set(p, off); off += p.length; }
      try { await receiveClip(x.msg, await open(key, all)); } catch (e) { log('⚠ 收到的內容無法解開：' + e.message, 'bad'); }
    }
  }
  async function receiveClip(msg, payload) {
    const from = msg.from || {};
    const kindOk = S.opts[msg.kind] !== false;
    if (!kindOk) { log('⏭ 不接收' + F_KIND(msg.kind) + '（同步設定已關閉）'); return; }
    const apply = !!S.opts.apply && msg.reason !== 'pull';
    const meta = { kind: msg.kind, text: msg.text, preview: msg.preview, from: from.name, device_id: from.id, files: (msg.meta || {}).files, app: (msg.meta || {}).app, category: (msg.meta || {}).category, apply };
    let r;
    try {
      if (msg.kind === 'text') r = await P.api('clip_receive', meta);
      else if (P.desktop) {
        const resp = await fetch('/clip-in?k=' + encodeURIComponent(P.key), { method: 'POST', body: payload, headers: { 'X-Session': P.sid, 'X-Meta': encodeURIComponent(JSON.stringify(meta)) } });
        const j = await resp.json();
        if (!j.ok) throw new Error(j.error);
        r = j.data;
      } else r = await global.LocalCore.receive(meta, payload);
    } catch (e) { log('⚠ 收到 ' + (from.name || '') + ' 的內容但存檔失敗：' + e.message, 'bad'); return; }
    log('📥 ' + F_KIND(msg.kind) + ' 「' + (msg.preview || msg.text || '').slice(0, 24) + '」← ' + (from.name || '') + (r && r.applied ? '（已放進剪貼簿）' : ''), 'ok');
    emit('received', { msg, id: r && r.id, applied: r && r.applied });
  }

  // ================================================================ 配對：隨機六碼
  const invId = async (code) => 'zmsclip-inv-' + (await sha('inv|' + code)).slice(0, 28);
  let invPeer = null, invTimer = null;

  async function ensureGroup() {
    if (S.group) return S.group;
    const g = { gid: randHex(6), name: me().name + ' 的群組', mode: 'random', secret: randHex(32) };
    await saveGroup(g);
    return g;
  }

  /** 產生隨機六碼並等待另一台輸入 */
  S.startInvite = async function () {
    S.stopInvite();
    await ensureGroup();
    if (S.state === 'off' || S.state === 'error') S.reconnect();
    const code = rand6();
    S.invite = { code, expires: Date.now() + INVITE_MIN * 60000, fails: 0 };
    emit('invite');
    try {
      invPeer = await openPeer(await invId(code));
    } catch (e) {
      S.invite = null; emit('invite');
      if (e && e.type === 'unavailable-id') return S.startInvite();     // 極少見：碼撞到，換一組
      throw new Error(errText(e));
    }
    log('🔢 配對碼 ' + code + ' 已產生，' + INVITE_MIN + ' 分鐘內有效');
    invTimer = setTimeout(() => { log('⌛ 配對碼已過期'); S.stopInvite(); }, INVITE_MIN * 60000);
    invPeer.on('connection', (conn) => {
      const nonce = randHex(16);
      conn.on('open', () => conn.send(plain({ t: 'chal', nonce, name: me().name })));
      queue(conn, async (u8) => {
        if (u8[0] !== 0 || !S.invite) return;
        const o = JSON.parse(dec.decode(u8.subarray(1)));
        if (o.t !== 'join') return;
        if (o.proof !== await sha(code + '|' + nonce + '|join')) {
          S.invite.fails++;
          conn.send(plain({ t: 'deny', left: 5 - S.invite.fails }));
          log('⛔ 有裝置輸入了錯誤的配對碼（第 ' + S.invite.fails + ' 次）', 'bad');
          if (S.invite.fails >= 5) { log('⛔ 錯誤太多次，這組配對碼已作廢'); S.stopInvite(); }
          return;
        }
        const k = await aesKey(code, 'zmsclip-invite|' + nonce);
        const box = await seal(k, enc.encode(JSON.stringify(S.group)));
        conn.send(plain({ t: 'grant', box: b64(box) }));
        log('🤝 ' + (o.dev && o.dev.name) + ' 配對成功，已加入群組', 'ok');
        if (o.dev) { S.peers.set(o.dev.id, Object.assign({}, o.dev, { online: false })); devSeen(o.dev); rosterChanged(); }
        emit('paired', o.dev);
        setTimeout(() => { try { conn.close(); } catch (e) { /* */ } }, 1500);
        S.stopInvite();                 // 一組碼只能用一次
      });
    });
  };
  S.stopInvite = function () {
    clearTimeout(invTimer);
    if (invPeer) { try { invPeer.destroy(); } catch (e) { /* */ } }
    invPeer = null;
    if (S.invite) { S.invite = null; emit('invite'); }
  };

  /** 輸入對方畫面上的六碼加入群組 */
  S.joinWithCode = async function (code) {
    code = String(code || '').replace(/\D/g, '');
    if (code.length !== 6) throw new Error('請輸入 6 位數字的配對碼');
    const p = await openPeer(null).catch((e) => { throw new Error(errText(e)); });
    try {
      return await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('對方沒有回應，請確認配對碼還在對方畫面上')), 20000);
        p.on('error', (e) => { if (e.type === 'peer-unavailable') { clearTimeout(t); reject(new Error('找不到這組配對碼：請確認數字正確、對方畫面上的碼還沒過期')); } });
        invId(code).then((id) => {
          const conn = p.connect(id, { serialization: 'raw', reliable: true, metadata: { invite: 1 } });
          let nonce = '';
          queue(conn, async (u8) => {
            if (u8[0] !== 0) return;
            const o = JSON.parse(dec.decode(u8.subarray(1)));
            if (o.t === 'chal') { nonce = o.nonce; conn.send(plain({ t: 'join', proof: await sha(code + '|' + nonce + '|join'), dev: me() })); }
            else if (o.t === 'deny') { clearTimeout(t); reject(new Error('配對碼不正確' + (o.left > 0 ? '（還可以試 ' + o.left + ' 次）' : ''))); }
            else if (o.t === 'grant') {
              clearTimeout(t);
              const g = JSON.parse(dec.decode(await open(await aesKey(code, 'zmsclip-invite|' + nonce), unb64(o.box))));
              await saveGroup(g);
              log('🤝 配對成功，已加入「' + g.name + '」', 'ok');
              resolve(g);
            }
          });
        });
      });
    } finally {
      setTimeout(() => p.destroy(), 1000);
      if (S.group) S.reconnect();
    }
  };

  // ================================================================ 配對：固定碼
  S.useFixed = async function (code) {
    const c = norm(code);
    if (c.length < 6) throw new Error('固定碼至少 6 個字');
    const secret = await sha('zmsclip-fixed|' + c);
    const g = { gid: (await sha('gid|' + secret)).slice(0, 12), name: '固定碼群組', mode: 'fixed', secret };
    await saveGroup(g);
    log('🔐 已改用固定碼群組，同一組固定碼的裝置會自動互連', 'ok');
    S.reconnect();
    return g;
  };

  S.leave = async function () {
    S.stopInvite(); S.stop();
    await P.api('group_leave').catch(() => 0);
    S.group = null; S.peers.clear();
    if (S.sim) S.peers.set(S.sim.id, S.sim.dev);
    emit('group'); rosterChanged();
    setState(S.sim ? 'sim' : 'off');
    log('🚪 已離開群組');
  };

  // ================================================================ 虛擬裝置（不用網路就能練習）
  const SIM_SAMPLES = [
    '虛擬 iPhone 傳來：會議改到下午 3 點，地點第二會議室。',
    '虛擬 iPhone 傳來：客戶地址 台北市中正區重慶南路一段 122 號',
    '虛擬 iPhone 傳來：今天拍的白板筆記已整理好，請 AI 助秘幫我條列重點。',
    '虛擬 iPhone 傳來：https://achir1015.github.io/zms-clipsync/',
  ];
  S.simStart = function () {
    if (S.sim) return;
    const dev = { id: 'sim-iphone', name: '🧪 虛擬 iPhone（練習用）', platform: '虛擬', online: true, virtual: true };
    S.sim = { id: dev.id, dev, n: 0 };
    S.peers.set(dev.id, dev);
    if (S.state === 'off' || S.state === 'error') setState('sim');
    log('🧪 虛擬 iPhone 上線了：你複製的東西會傳給它，也可以讓它傳一筆過來', 'ok');
    rosterChanged();
  };
  S.simStop = function () {
    if (!S.sim) return;
    S.peers.delete(S.sim.id);
    S.sim = null;
    if (S.state === 'sim') setState('off');
    log('🧪 虛擬 iPhone 已離線');
    rosterChanged();
  };
  S.simSend = async function () {
    if (!S.sim) S.simStart();
    const text = SIM_SAMPLES[S.sim.n++ % SIM_SAMPLES.length];
    await wait(400);
    return receiveClip({ t: 'clip', from: S.sim.dev, kind: 'text', text, preview: text, meta: { app: '虛擬裝置', category: '' }, reason: 'send' }, null);
  };
  function simReceive(msg) {
    setTimeout(() => log('🧪 虛擬 iPhone 收到了' + F_KIND(msg.kind) + '「' + (msg.preview || msg.text || '').slice(0, 20) + '」', 'ok'), 500);
  }

  global.Sync = S;
})(window);
