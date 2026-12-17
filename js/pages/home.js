/* 首頁：說明、統計、最近複製的內容、互傳狀態、常用捷徑 */
(function (global) {
  'use strict';
  const { h } = global.UI;
  const P = global.Platform;
  const F = global.F;
  let off = null;

  async function render(main) {
    const st = P.desktop ? await P.get('state') : {};
    const stats = await P.get('stats').catch(() => ({}));
    const hk = P.keyLabel((st.hotkey || {}).combo || '');
    const watchBtn = h('button', { id: 'homeWatch' });
    const setWatch = (on) => { watchBtn.textContent = on ? '⏸ 暫停記錄' : '▶ 繼續記錄'; watchBtn.className = on ? '' : 'primary'; watchBtn.dataset.on = on ? '1' : ''; };
    setWatch(st.watching !== false);
    watchBtn.onclick = async () => { const r = await P.api('watch', { on: !watchBtn.dataset.on }); setWatch(r.watching); global.UI.toast(r.watching ? '繼續記錄剪貼簿' : '已暫停記錄（複製密碼等私密內容時可以先暫停）', 'ok'); };

    const addBox = h('textarea', { id: 'homePaste', rows: 3, class: 'wide', style: { width: '100%' }, placeholder: P.desktop ? '電腦版會自動記錄你複製的每一筆；也可以在這裡貼上或輸入文字，按「存成一筆」' : '在這裡貼上（Ctrl＋V／長按貼上）或輸入文字，按「存成一筆」；已配對時會同步到其他裝置' });
    const save = async () => {
      if (!addBox.value.trim()) return global.UI.toast('請先貼上或輸入內容', 'err');
      try { await P.api('clip_add', { text: addBox.value }); addBox.value = ''; global.UI.toast('已存進剪貼簿歷史', 'ok'); refreshRecent(); } catch (e) { global.UI.toast(e.message, 'err'); }
    };
    const readBtn = P.native ? h('button', { onclick: async () => {
      try {
        const r = await global.App.readNativeClip(true);
        if (!r || r.empty) global.UI.toast('剪貼簿是空的', 'err');
        else { global.UI.toast(r.new === false ? '這筆已經在歷史裡（移到最上面）' : '已存進剪貼簿歷史', 'ok'); refreshRecent(); }
      } catch (e) { global.UI.toast(e.message, 'err'); }
    } }, '📥 讀取剪貼簿') : !P.desktop && navigator.clipboard && navigator.clipboard.readText ? h('button', { onclick: async () => {
      try { addBox.value = await navigator.clipboard.readText(); save(); } catch (e) { global.UI.toast('瀏覽器不允許讀取剪貼簿，請直接在框裡貼上', 'err'); }
    } }, '📥 讀取剪貼簿') : null;
    const autoBox = P.native ? h('label', { class: 'small', style: { display: 'inline-flex', gap: '6px', alignItems: 'center', marginLeft: '8px' } },
      h('input', { type: 'checkbox', checked: localStorage.getItem('cs.iosAuto') !== '0', onchange: (e) => localStorage.setItem('cs.iosAuto', e.target.checked ? '1' : '0') }),
      '回到 App 時自動記錄剪貼簿') : null;

    const kpiBox = h('div', { class: 'kpis', id: 'homeKpis', style: { marginBottom: '14px' } });
    const drawKpis = (st) => {
      kpiBox.innerHTML = '';
      kpiBox.append(kpi(st.total, '歷史筆數'), kpi(st.today, '今天複製'), kpi(st.pinned, '釘選'), kpi(st.images, '圖片'), kpi(st.files, '檔案'),
        kpi(st.sent, '已傳出'), kpi(st.received, '已收到'), kpi(st.devices, '已配對裝置'), kpi(st.ai, 'AI 助秘次數'));
    };
    drawKpis(stats);
    const recent = h('div', { id: 'homeRecent' });
    async function refreshRecent() {
      const r = await P.api('clips', { limit: 8 });
      recent.innerHTML = '';
      if (!r.items.length) recent.append(h('div', { class: 'empty' }, h('div', { class: 'big' }, '📋'), '還沒有記錄。複製任何文字、圖片或檔案就會出現在這裡；或到「系統 → 虛擬範例」建立練習資料。'));
      r.items.forEach((c) => recent.append(h('div', { class: 'citem', onclick: () => global.App.go('history', { id: c.id }) },
        h('div', { class: 'ic' }, F.KIND[c.kind]),
        h('div', { class: 'tx' }, global.App.clipThumb(c), h('p', {}, (c.sensitive ? '🔒 ' : '') + c.preview),
          h('small', {}, h('span', {}, F.ago(c.created_at)), c.source && c.source !== '本機' ? h('span', { class: 'pill run' }, '來自 ' + c.source) : null, c.app ? h('span', {}, c.app) : null)),
        h('div', { class: 'fl' }, c.pinned ? '📌' : '', c.fav ? '⭐' : ''))));
      global.App.fillThumbs(recent);
    }

    const S = global.Sync;
    const syncCard = h('div', { class: 'card', id: 'homeSync' });
    const drawSync = () => {
      syncCard.innerHTML = '';
      const n = S ? S.onlineCount() : 0;
      syncCard.append(h('h2', {}, '🔄 多機互傳'),
        !S || !S.group ? h('p', { class: 'hint' }, '還沒有配對其他裝置。到「多機互傳」按「產生配對碼」，在另一台輸入同一組六碼就完成配對；也可以先用虛擬 iPhone 練習。')
          : h('p', {}, h('span', { class: 'dot ' + (n ? 'ok' : 'warn') }), n ? '目前有 ' + n + ' 台裝置在線上：' + [...S.peers.values()].filter((p) => p.online).map((p) => p.name).join('、') : '已配對，等待其他裝置上線'),
        h('p', { class: 'hint' }, '自動同步：' + (S && S.opts.auto ? '開啟（複製就會傳到其他裝置）' : '關閉（要手動按「傳送」）') + '；收到後' + (S && S.opts.apply ? '自動放進剪貼簿' : '只存進歷史')),
        h('button', { class: 'primary', onclick: () => global.App.go('sync') }, '前往多機互傳'));
    };
    drawSync();
    if (S) { if (off) off(); const o1 = S.on(drawSync); const o2 = global.App.onClip(() => { refreshRecent(); P.get('stats').then(drawKpis).catch(() => 0); }); off = () => { o1(); o2(); }; }

    main.append(
      h('div', { class: 'hero' }, h('div', {},
        h('h1', {}, '📋 資料助秘跨裝置同步剪貼簿'),
        h('p', {}, '複製一次，各平台都能貼：Windows、Mac、iPhone、iPad、Android 與線上版之間互傳文字、圖片與檔案，連歷史紀錄也能互相調閱。配對用六碼隨機或固定碼認證，資料在裝置之間直接加密傳送。文書、影音剪輯、修圖時，還有 AI 助秘幫你摘要、翻譯、潤飾、彙整素材。'),
        h('div', { class: 'row-flex' },
          P.desktop ? watchBtn : null,
          h('button', { class: 'primary', onclick: () => global.App.quickPaste() }, '⚡ 快速貼上' + (hk ? '（' + hk + '）' : '')),
          h('button', { onclick: () => global.Guide && global.Guide.menu() }, '🔊 語音教學')),
        P.desktop && st.hotkey && st.hotkey.error ? h('p', { class: 'err-msg' }, st.hotkey.error + '（可到「系統 → 一般設定」換一組）') : null)),
      kpiBox,
      h('div', { class: 'grid2' },
        h('div', {},
          h('div', { class: 'card' }, h('h2', {}, '✍️ 貼上或輸入'), addBox, h('div', { class: 'acts' }, h('button', { class: 'primary', onclick: save }, '💾 存成一筆'), readBtn, autoBox),
            P.ios ? h('p', { class: 'hint small' }, '第一次讀取時 iPhone 會問「允許貼上」；到「設定 → 資料助秘剪貼簿 → 從其他 App 貼上」選「允許」就不會再問。') : P.android ? h('p', { class: 'hint small' }, 'Android 只讓畫面在前面的 App 讀剪貼簿：在別的 App 複製後切回這個 App 就會自動記錄；也可以在別的 App 按「分享」選「資料助秘剪貼簿」。') : null),
          syncCard,
          h('div', { class: 'card' }, h('h2', {}, '常用功能'), h('div', { class: 'quick-grid' },
            quick('📋', '剪貼簿歷史', '搜尋、分類、釘選', 'history'), quick('🔄', '多機互傳', '配對與收發', 'sync'),
            quick('🤖', 'AI 助秘', '摘要翻譯潤飾', 'ai'), quick('🧩', '範本', '常用片語一鍵複製', 'templates'),
            quick('🧪', '虛擬範例', '練習用資料', 'admin', 'demo')))),
        h('div', { class: 'card' }, h('h2', {}, '🕘 最近複製'), recent, h('div', { class: 'acts' }, h('button', { onclick: () => global.App.go('history') }, '查看全部歷史 →')))));
    await refreshRecent();
  }
  function kpi(v, label) { return h('div', { class: 'kpi' }, h('b', {}, String(v || 0)), h('small', {}, label)); }
  function quick(icon, name, desc, page, sub) {
    return h('button', { class: 'quick', onclick: () => global.App.go(page, sub) }, h('b', {}, icon), h('span', {}, name), h('small', {}, desc));
  }

  global.App.register('home', { render, leave: () => { if (off) { off(); off = null; } }, refresh: () => global.App.go('home') });
})(window);
