/* 主程式：登入（電腦版）、上方分頁、剪貼簿事件（長輪詢）、自動同步、快速貼上、版本更新提示。 */
(function (global) {
  'use strict';
  const { $, h } = global.UI;
  const P = global.Platform;
  const F = global.F;

  const App = { pages: {}, cur: null, curName: '' };
  const TABS = [
    ['home', '🏠 首頁', null], ['history', '📋 剪貼簿歷史', 'CLIP'], ['sync', '🔄 多機互傳', 'SYNC'], ['ai', '🤖 AI 助秘', 'AI'],
    ['templates', '🧩 範本', 'CLIP'], ['admin', '⚙️ 系統', null],
  ];
  const REPO = 'achir1015/zms-clipsync';
  const clipListeners = new Set();
  App.onClip = (fn) => { clipListeners.add(fn); return () => clipListeners.delete(fn); };

  App.register = (name, page) => { App.pages[name] = page; };

  App.go = async function (name, arg) {
    if (App.cur && App.cur.leave) { try { App.cur.leave(); } catch (e) { /* 離開頁面時的清理錯誤不影響切換 */ } }
    const page = App.pages[name] || App.pages.home;
    App.cur = page; App.curName = name;
    document.body.dataset.page = name;
    global.UI.$$('#tabs button').forEach((b) => { b.classList.toggle('on', b.dataset.p === name); if (b.dataset.p === name) b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); });
    const main = $('#main');
    main.innerHTML = '';
    main.scrollTop = 0;
    try { await page.render(main, arg); } catch (e) { console.error(e); main.append(h('div', { class: 'card err' }, '畫面載入失敗：' + e.message)); }
    if (location.hash.slice(1) !== name) history.replaceState(null, '', '#' + name);
  };

  function buildTabs() {
    const nav = $('#tabs');
    nav.innerHTML = '';
    for (const [p, label, func] of TABS) {
      if (func && !P.can(func, 1)) continue;
      nav.append(h('button', { 'data-p': p, onclick: () => App.go(p) }, label));
    }
    const u = $('#btnUser');
    if (P.desktop && P.user) {
      u.innerHTML = ''; u.append('👤', h('span', { class: 'lbl' }, ' ' + P.user.name));
      u.onclick = () => global.UI.menu(u, [
        { text: '修改密碼', run: changePw },
        { text: '登出', run: () => logout(false) },
        { text: '登出並取消「記住我」', run: () => logout(true) },
      ]);
    } else {
      u.innerHTML = P.mobileApp ? '📱<span class="lbl"> 手機版</span>' : '🌐<span class="lbl"> 線上版</span>';
      u.onclick = () => App.go('admin');
    }
    const q = $('#btnQuick');
    q.classList.toggle('hide', !P.can('CLIP', 1));
    q.onclick = () => App.quickPaste();
    const hk = (P.state && P.state.hotkey) || {};
    if (P.desktop && hk.combo) q.title = '快速貼上（' + P.keyLabel(hk.combo) + '）';
    $('#syncBadge').onclick = () => P.can('SYNC', 1) && App.go('sync');
  }

  async function changePw() {
    const o = h('input', { type: 'password', placeholder: '舊密碼' }), n = h('input', { type: 'password', placeholder: '新密碼（至少 6 個字）' });
    global.UI.dialog({ title: '修改密碼', body: h('div', { class: 'form' }, o, n), buttons: [{ text: '取消' }, { text: '儲存', cls: 'primary', onclick: async () => {
      try { await P.api('password', { old: o.value, new: n.value }); global.UI.toast('密碼已更新', 'ok'); } catch (e) { global.UI.toast(e.message, 'err'); return false; }
    } }] });
  }
  async function logout(forget) {
    global.Sync && global.Sync.stop();
    await P.api('logout', { forget }).catch(() => 0);
    P.setSession(''); P.user = null;
    sessionStorage.setItem('cs_noauto', '1');
    location.reload();
  }

  // ---------------------------------------------------------------- 電腦版：等資料庫、建立管理員、登入
  async function waitReady() {
    const msg = $('#splashMsg');
    for (let i = 0; i < 400; i++) {
      try {
        const st = await P.get('state');
        P.state = st;
        if (st.error) { msg.textContent = st.error; return null; }
        if (st.ready) return st;
        msg.textContent = i > 6 ? '第一次使用要建立資料庫，大約 20～30 秒，請稍候…' : '資料庫啟動中…';
      } catch (e) { msg.textContent = e.message; }
      await new Promise((r) => setTimeout(r, 600));
    }
    return null;
  }
  function loginDialog(st) {
    return new Promise((resolve) => {
      const setup = !st.has_users;
      const uid = h('input', { placeholder: '帳號', value: setup ? 'admin' : (st.last_user || '') });
      const name = h('input', { placeholder: '姓名' });
      const pw = h('input', { type: 'password', placeholder: setup ? '密碼（至少 6 個字）' : '密碼' });
      const rem = h('input', { type: 'checkbox', checked: true });
      const err = h('div', { class: 'err-msg' });
      const go = async () => {
        try {
          const r = await P.api(setup ? 'setup' : 'login', { uid: uid.value, name: name.value || uid.value, pw: pw.value, remember: rem.checked });
          P.setSession(r.session); P.user = r.user; sessionStorage.removeItem('cs_noauto'); close(); resolve(r.user);
        } catch (e) { err.textContent = e.message; }
      };
      pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      const body = h('div', { class: 'form login' },
        h('div', { class: 'login-logo' }, h('img', { src: 'icons/icon-192.png', alt: '' }), h('div', {}, h('b', {}, '資料助秘跨裝置同步剪貼簿'), h('small', {}, 'v' + global.CS_VERSION))),
        setup ? h('p', { class: 'hint' }, '第一次使用：請建立系統管理員帳號。之後可以在「系統」新增同事的帳號與權限，或一鍵建立「虛擬範例」練習。') : null,
        uid, setup ? name : null, pw,
        h('label', { class: 'small' }, rem, ' 這台電腦記住我（下次打開不用再輸入密碼）'), err,
        !setup ? h('p', { class: 'hint small' }, '想先試用？請管理員在「系統 → 虛擬範例」建立範例帳號（demo_user／demo123）。') : null);
      const close = global.UI.dialog({ title: setup ? '建立系統管理員' : '登入', body, modal: true, width: '440px', buttons: [{ text: setup ? '建立並登入' : '登入', cls: 'primary', onclick: () => { go(); return false; } }] });
      setTimeout(() => (setup || uid.value ? pw : uid).focus(), 60);
    });
  }

  global.__zmsBack = function () {
    if (global.Guide && global.Guide.running && global.Guide.running()) { global.Guide.stop(); return true; }
    const qp = document.querySelector('.qp-back');
    if (qp) { qp.remove(); return true; }
    const dl = document.querySelectorAll('.dlg-back');
    if (dl.length) { const x = dl[dl.length - 1].querySelector('.dlg-x'); if (x) { x.click(); return true; } return false; }
    if (App.curName && App.curName !== 'home') { App.go('home'); return true; }
    return false;
  };
  global.__zmsPause = function () { if (global.Guide) global.Guide.stop(); };

  App.start = async function () {
    document.title = '資料助秘跨裝置同步剪貼簿';
    if (P.desktop) {
      const st = await waitReady();
      if (!st) return;
      if (st.user && P.sid) P.user = st.user;
      else {
        let ok = false;
        if (st.remember_user && !sessionStorage.getItem('cs_noauto')) {
          try { const r = await P.api('login_auto'); P.setSession(r.session); P.user = r.user; ok = true; } catch (e) { /* 改用輸入密碼 */ }
        }
        if (!ok) await loginDialog(st);
      }
      P.state = await P.get('state');
      P.onLoggedOut = () => { global.UI.toast('登入已過期，請重新登入', 'err'); setTimeout(() => location.reload(), 1500); };
    } else {
      await global.LocalCore.start();
      if (P.native) iosClipWatch();
    }
    if (P.web && 'serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => 0);
    $('#splash').remove();
    buildTabs();
    const first = (location.hash.slice(1) || 'home').split('/')[0];
    await App.go(App.pages[first] ? first : 'home');
    window.addEventListener('hashchange', () => {
      const n = (location.hash.slice(1) || 'home').split('/')[0];
      if (n !== App.curName && App.pages[n]) App.go(n);
    });
    if (P.can('SYNC', 1)) global.Sync.start().catch((e) => console.warn(e));
    eventLoop();
    setTimeout(App.checkUpdate, 3000);
    setTimeout(() => global.Guide && global.Guide.autoStart(), 1200);
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.shiftKey && (e.key === 'F' || e.key === 'f')) { e.preventDefault(); App.quickPaste(); }
    });
  };

  // ---------------------------------------------------------------- 剪貼簿事件
  /** iPhone／iPad App：回到 App、或開著 App 時（例如 iPad 分割畫面）剪貼簿有新內容就自動記錄。
   *  只看變更序號不會跳出「允許貼上」；真的變了才讀取。可在首頁關掉（cs.iosAuto＝0）。 */
  function iosClipWatch() {
    let last = Number(localStorage.getItem('cs.iosCount') || -1), busy = false;
    App.readNativeClip = async (force) => {
      if (busy) return null;
      busy = true;
      try {
        const i = await P.native('clip_info');
        if (!force && (i.count === last || localStorage.getItem('cs.iosAuto') === '0')) return null;
        last = i.count; localStorage.setItem('cs.iosCount', String(last));
        if (!force && i.count === P.ownCount) return null;
        if (!i.hasText && !i.hasImage && !i.hasURL) return force ? { id: 0, empty: true } : null;
        const r = await P.native('clip_read');
        if (r.kind === 'none') return force ? { id: 0, empty: true } : null;
        return await global.LocalCore.call('clip_capture', { kind: r.kind, text: r.text, png: r.png, app: P.platformName() });
      } finally { busy = false; }
    };
    const tick = () => { if (document.visibilityState === 'visible') App.readNativeClip(false).catch(() => 0); };
    global.__zmsActive = tick;
    document.addEventListener('visibilitychange', tick);
    setInterval(tick, 2000);
    setTimeout(tick, 800);
  }

  /** Android／iPhone：其他 App「分享」送來的文字或圖片，存成一筆（會照常傳給已配對的裝置） */
  App.fromShare = async function (o) {
    try {
      const r = await global.LocalCore.call('clip_capture', { kind: o.kind, text: o.text, png: o.png, app: '分享' });
      global.UI.toast(o.kind === 'image' ? '已收下分享的圖片' : '已收下分享的文字', 'ok');
      return r;
    } catch (e) { global.UI.toast(e.message, 'err'); }
  };

  App.dispatch = function (ev) {
    clipListeners.forEach((fn) => { try { fn(ev); } catch (e) { console.error(e); } });
    if (ev.type === 'reload' && App.cur && App.cur.refresh) App.cur.refresh();
    const S = global.Sync;
    if (ev.type === 'clip' && ev.local && S && S.opts.auto && S.connected() && !ev.sensitive) {
      S.sendClip(ev.id, '', 'auto').catch((e) => global.UI.toast('自動同步失敗：' + e.message, 'err'));
    }
  };
  async function eventLoop() {
    if (!P.desktop) return;                       // 線上版由 LocalCore 直接呼叫 App.dispatch
    let after = -1, fails = 0;
    for (;;) {
      try {
        const r = await P.get('clip_wait', { after });
        if (after >= 0) r.events.forEach(App.dispatch);
        after = r.seq; fails = 0;
      } catch (e) {
        fails++;
        await new Promise((res) => setTimeout(res, Math.min(10000, 1000 * fails)));
      }
    }
  }

  // ---------------------------------------------------------------- 快速貼上
  App.quickPaste = async function () {
    if (!P.can('CLIP', 1)) return;
    const old = document.querySelector('.qp-back');
    if (old) { old.querySelector('input').focus(); return; }
    let items = [], sel = 0, tpls = [];
    const inp = h('input', { type: 'search', placeholder: '輸入關鍵字搜尋，↑↓ 選擇，Enter 貼上（數字鍵 1～9 直接貼）' });
    const list = h('div', { class: 'list' });
    const back = h('div', { class: 'qp-back' });
    const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); };
    back.append(h('div', { class: 'qp' },
      h('div', { class: 'top' }, h('b', {}, '⚡'), inp, h('button', { class: 'small', onclick: close }, '✕')),
      list,
      h('div', { class: 'foot' }, h('span', {}, 'Enter：貼到剛才的程式'), h('span', {}, 'Shift＋Enter：只複製'), h('span', {}, 'Esc：關閉'),
        P.desktop ? h('span', {}, '在任何程式按 ' + P.keyLabel(((P.state || {}).hotkey || {}).combo || 'Alt+Shift+V') + ' 叫出這個視窗') : null)));
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
    document.body.append(back);
    setTimeout(() => inp.focus(), 30);
    const pick = async (i, copyOnly) => {
      const it = items[i];
      if (!it) return;
      try {
        let res;
        if (it.tpl) { const r = await P.api('template_use', { id: it.id, paste: !copyOnly && P.desktop }); if (!P.desktop) { if (P.native) await P.nativeWriteText(r.text); else await navigator.clipboard.writeText(r.text); } }
        else {
          const c = it.kind === 'text' && !P.desktop ? await P.api('clip_get', { id: it.id }) : it;
          res = await P.copyClip(c, { paste: !copyOnly && P.desktop });
        }
        close();
        if (res && res.need_ax) global.UI.toast('已複製，請按 ⌘V 貼上。要自動貼上：系統設定 → 隱私權與安全性 → 輔助使用，打開「資料助秘跨裝置同步剪貼簿」', 'err');
        else if (copyOnly || !P.desktop) global.UI.toast('已複製到剪貼簿', 'ok');
      } catch (e) { global.UI.toast(e.message, 'err'); }
    };
    const draw = () => {
      list.innerHTML = '';
      if (!items.length) list.append(h('div', { class: 'empty' }, '沒有符合的項目'));
      items.forEach((it, i) => {
        const row = h('div', { class: 'row' + (i === sel ? ' sel' : ''), onclick: () => pick(i), onmousemove: () => { if (sel !== i) { sel = i; draw(); } } },
          h('span', {}, it.tpl ? '🧩' : F.KIND[it.kind]),
          h('div', {}, h('div', {}, it.tpl ? it.name : (it.sensitive ? '🔒 ' : '') + (it.preview || '').slice(0, 90)),
            h('small', { class: 'muted' }, it.tpl ? '範本' : [F.ago(it.created_at), it.source !== '本機' ? '來自 ' + it.source : '', it.category].filter(Boolean).join('・'))),
          i < 9 ? h('kbd', {}, String(i + 1)) : h('span'));
        list.append(row);
        if (i === sel) setTimeout(() => row.scrollIntoView({ block: 'nearest' }), 0);
      });
    };
    let t = null;
    const load = async () => {
      const q = inp.value.trim();
      const r = await P.api('clips', { q, limit: 40 });
      if (!tpls.length) tpls = await P.get('templates').catch(() => []);
      const tm = q ? tpls.filter((x) => (x.name + x.body).includes(q)) : [];
      items = r.items.concat(tm.map((x) => ({ tpl: true, id: x.id, name: x.name })));
      sel = 0; draw();
    };
    inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 180); });
    const onKey = (e) => {
      if (!document.body.contains(back)) return;
      if (e.key === 'Escape') { e.preventDefault(); close(); if (P.desktop) P.api('native', { what: 'minimize' }).catch(() => 0); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); draw(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); pick(sel, e.shiftKey); }
      else if (/^[1-9]$/.test(e.key) && (e.target !== inp || !inp.value)) { e.preventDefault(); pick(Number(e.key) - 1); }
    };
    document.addEventListener('keydown', onKey, true);
    load().catch((e) => global.UI.toast(e.message, 'err'));
  };

  /** 共用：剪貼簿一筆的圖示＋摘要（各頁清單用） */
  App.clipThumb = (c) => (c.kind === 'image' ? h('img', { class: 'thumb', src: P.desktop ? P.mediaUrl(c.id) : '', 'data-lid': P.desktop ? null : c.id, alt: c.preview, loading: 'lazy' }) : null);
  App.fillThumbs = (root) => {
    if (P.desktop) return;
    global.UI.$$('img[data-lid]', root).forEach(async (img) => {
      try { img.src = URL.createObjectURL(await P.mediaBlob(Number(img.dataset.lid))); } catch (e) { /* */ }
      img.removeAttribute('data-lid');
    });
  };

  /** 版本更新：電腦版問程式核心（GitHub Releases）；線上版比對 version.json；手機 App 查 Release 檔案 */
  App.checkUpdate = async function (manual) {
    try {
      let info = null;
      if (P.desktop) {
        const r = await P.get('update_check');
        if (!r.latest && r.info) info = { version: r.info.version, notes: r.info.notes, install: P.can('SYS', 2) && !!r.info.name, page: r.info.page };
        else if (manual) global.UI.toast(r.note || '已經是最新版（' + r.current + '）', 'ok');
      } else if (P.mobileApp) {
        const r = await fetch('https://api.github.com/repos/' + REPO + '/releases/latest').then((x) => x.json());
        const v = (r.tag_name || '').replace(/^v/, '');
        const want = P.ios ? 'ZMSClipSync-ios.ipa' : '-android.apk';
        if (v && newer(v, global.CS_VERSION) && (r.assets || []).some((a) => a.name.includes(want))) info = { version: v, notes: r.body || '', page: P.ios ? 'https://achir1015.github.io/zms-clipsync/ios/' : r.html_url };
        else if (manual) global.UI.toast('已經是最新版（' + global.CS_VERSION + '）', 'ok');
      } else {
        const r = await fetch('version.json', { cache: 'no-store' }).then((x) => x.json());
        if (newer(r.version, global.CS_VERSION)) info = { version: r.version, notes: '線上版重新整理就會更新', reload: true };
        else if (manual) global.UI.toast('已經是最新版（' + global.CS_VERSION + '）', 'ok');
      }
      if (info) showUpdate(info);
    } catch (e) { if (manual) global.UI.toast('無法檢查更新：' + e.message, 'err'); }
  };
  function newer(a, b) {
    const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
    return false;
  }
  function showUpdate(info) {
    const btns = [{ text: '稍後' }];
    if (info.reload) btns.push({ text: '立即更新', cls: 'primary', onclick: () => location.reload(true) });
    else if (info.install) btns.push({ text: '下載並安裝', cls: 'primary', onclick: async () => {
      global.UI.toast('下載中，完成後會自動關閉並安裝新版…', 'ok');
      try { await P.api('update_install'); } catch (e) { global.UI.toast(e.message, 'err'); }
    } });
    else if (info.page) btns.push({ text: '前往下載', cls: 'primary', onclick: () => P.openUrl(info.page) });
    global.UI.dialog({ title: '🎉 有新版本 ' + info.version, body: h('div', {}, h('p', {}, '目前版本 ' + global.CS_VERSION + '，可以更新到 ' + info.version + '。'), h('pre', { class: 'notes' }, (info.notes || '').slice(0, 1500))), buttons: btns });
  }

  global.App = App;
})(window);
