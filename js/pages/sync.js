/* 多機互傳畫面：配對（隨機六碼／固定碼）、裝置清單、看對方歷史、虛擬 iPhone、同步選項、紀錄 */
(function (global) {
  'use strict';
  const { h } = global.UI;
  const P = global.Platform;
  const F = global.F;
  const U = global.UI;
  let off = null, tick = null;

  const STATE_TEXT = {
    off: ['warn', '尚未配對'], connecting: ['warn', '連線中…'], hub: ['ok', '已連線（這台是主機）'], member: ['ok', '已連線'],
    error: ['bad', '連不上'], sim: ['ok', '練習模式（只有虛擬 iPhone）'],
  };

  async function render(main) {
    const S = global.Sync;
    const status = h('div', { class: 'card', id: 'syncStatus' });
    const pair = h('div', { class: 'card', id: 'syncPair' });
    const devs = h('div', { class: 'card', id: 'syncDevs' });
    const sim = h('div', { class: 'card', id: 'syncSim' });
    const opts = h('div', { class: 'card', id: 'syncOpts' });
    const logCard = h('div', { class: 'card', id: 'syncLog' });
    const hist = h('div', { class: 'card hide', id: 'syncHist' });
    const xfer = h('div', { class: 'card', id: 'syncXfer' });
    main.append(h('div', { class: 'grid2' }, h('div', {}, status, pair, sim, opts), h('div', {}, devs, hist, logCard, xfer)));

    function drawStatus() {
      const [cls, txt] = STATE_TEXT[S.state] || STATE_TEXT.off;
      const name = h('input', { value: S.opts.name || '', placeholder: '例如：辦公室電腦、我的 iPhone', style: { maxWidth: '220px' } });
      status.innerHTML = '';
      status.append(h('h2', {}, '🔄 多機互傳'),
        h('p', {}, h('span', { class: 'dot ' + cls }), h('b', {}, txt), S.error ? h('span', { class: 'err-msg' }, '　' + S.error) : null),
        S.group ? h('p', { class: 'hint' }, '群組：' + S.group.name + '（' + (S.group.mode === 'fixed' ? '固定碼' : '六碼配對') + '）・在線 ' + S.onlineCount() + ' 台') : null,
        h('div', { class: 'row-flex' }, h('span', {}, '這台的名稱'), name,
          h('button', { class: 'small', onclick: () => { S.saveOpts({ name: name.value.trim() }); U.toast('已更新名稱', 'ok'); } }, '儲存'),
          S.group && S.state !== 'connecting' ? h('button', { class: 'small', onclick: () => S.reconnect() }, '🔁 重新連線') : null),
        h('p', { class: 'hint small' }, '傳送方式：裝置之間用 WebRTC 直接傳，內容以群組金鑰 AES-GCM 加密；配對伺服器只負責牽線，看不到內容。兩台不必在同一個網路。'));
    }

    function drawPair() {
      pair.innerHTML = '';
      pair.append(h('h2', {}, '🤝 配對新裝置'));
      if (S.invite) {
        const left = Math.max(0, Math.round((S.invite.expires - Date.now()) / 1000));
        pair.append(h('p', {}, '在另一台裝置的「多機互傳 → 輸入配對碼」輸入：'),
          h('div', { class: 'code6', id: 'inviteCode' }, S.invite.code.replace(/(\d{3})(\d{3})/, '$1 $2')),
          h('p', { class: 'hint', id: 'inviteLeft' }, '有效時間 ' + Math.floor(left / 60) + ' 分 ' + (left % 60) + ' 秒；只能用一次，輸錯 5 次自動作廢。'),
          h('button', { onclick: () => S.stopInvite() }, '取消配對碼'));
      } else {
        pair.append(h('p', { class: 'hint' }, '方法一：隨機六碼（最安全）。這台按「產生配對碼」，另一台輸入同樣的 6 個數字。'),
          h('button', { class: 'primary', id: 'btnInvite', onclick: async () => { try { await S.startInvite(); } catch (e) { U.toast(e.message, 'err'); } } }, '🔢 產生配對碼'));
      }
      const code = h('input', { class: 'code-in', id: 'joinCode', inputmode: 'numeric', maxlength: 7, placeholder: '000000' });
      const join = async (btn) => {
        btn.disabled = true; btn.textContent = '配對中…';
        try { await S.joinWithCode(code.value); U.toast('配對成功！', 'ok'); code.value = ''; } catch (e) { U.toast(e.message, 'err'); }
        btn.disabled = false; btn.textContent = '加入';
      };
      code.addEventListener('keydown', (e) => { if (e.key === 'Enter') join(e.target.nextSibling); });
      pair.append(h('h3', {}, '輸入配對碼'), h('div', { class: 'row-flex' }, code, h('button', { class: 'primary', onclick: (e) => join(e.target) }, '加入')));
      const fixed = h('input', { type: 'password', placeholder: '至少 6 個字，例如公司內部約定的一組碼', id: 'fixedCode' });
      pair.append(h('h3', {}, '方法二：固定碼'),
        h('p', { class: 'hint small' }, '每台輸入同一組固定碼就會自動互連，適合自己的多台裝置長期使用。請用不容易猜到的碼。'),
        h('div', { class: 'row-flex' }, fixed, h('button', { onclick: async () => { try { await S.useFixed(fixed.value); fixed.value = ''; U.toast('已套用固定碼', 'ok'); } catch (e) { U.toast(e.message, 'err'); } } }, '套用')));
      if (S.group) pair.append(h('div', { class: 'acts' }, h('button', { class: 'danger small', onclick: async () => { if (await U.confirm('離開目前的群組？之後要重新配對才能互傳。')) S.leave(); } }, '🚪 離開群組')));
    }

    async function drawDevs() {
      const known = await P.get('group').then((r) => r.devices || []).catch(() => []);
      devs.innerHTML = '';
      devs.append(h('h2', {}, '📱 裝置'));
      const list = h('div', { class: 'devs' });
      list.append(h('div', { class: 'dev me on' }, h('div', { class: 'nm' }, h('span', { class: 'ic' }, F.PLAT[P.platformName()] || '💻'), (S.opts.name || '這台') + '（這台）'), h('small', {}, P.platformName())));
      const online = [...S.peers.values()];
      const seen = new Set(online.map((p) => p.id));
      online.forEach((d) => list.append(devRow(d, known.find((k) => k.device_id === d.id))));
      known.filter((k) => !seen.has(k.device_id)).forEach((k) => list.append(devRow({ id: k.device_id, name: k.name, platform: k.platform, online: false }, k)));
      if (!online.length && !known.length) list.append(h('p', { class: 'hint' }, '還沒有其他裝置。先配對，或在左邊開啟「虛擬 iPhone」練習。'));
      devs.append(list);
    }
    function devRow(d, k) {
      const blocked = k && k.blocked;
      return h('div', { class: 'dev' + (d.online ? ' on' : '') },
        h('div', { class: 'nm' }, h('span', { class: 'ic' }, F.PLAT[d.platform] || '💻'), d.name, blocked ? h('span', { class: 'pill' }, '已封鎖') : null),
        h('small', {}, d.online ? '🟢 在線上' : '⚪ 離線' + (k && k.last_seen ? '・最後 ' + F.ago(k.last_seen) : '')),
        h('div', { class: 'acts' },
          d.online ? h('button', { class: 'small', onclick: () => sendLatest(d) }, '📤 傳最新一筆') : null,
          d.online && !d.virtual ? h('button', { class: 'small', onclick: () => askHistory(d) }, '🕘 看對方歷史') : null,
          k && !d.virtual ? h('button', { class: 'small', onclick: async () => { await P.api('device_update', { device_id: d.id, blocked: blocked ? 0 : 1 }); drawDevs(); } }, blocked ? '解除封鎖' : '🚫 封鎖') : null,
          k && !d.online ? h('button', { class: 'small', onclick: async () => { await P.api('device_update', { device_id: d.id, remove: 1 }); drawDevs(); } }, '移除') : null));
    }
    async function sendLatest(d) {
      const r = await P.api('clips', { limit: 1 });
      if (!r.items.length) return U.toast('還沒有剪貼簿歷史', 'err');
      try { await S.sendClip(r.items[0].id, d.id, 'send'); U.toast('已傳給 ' + d.name, 'ok'); } catch (e) { U.toast(e.message, 'err'); }
    }
    let wantRid = '', histFrom = null;
    async function askHistory(d) {
      histFrom = d;
      hist.classList.remove('hide');
      hist.innerHTML = '';
      hist.append(h('h2', {}, '🕘 ' + d.name + ' 的歷史'), h('p', { class: 'hint' }, h('span', { class: 'spin' }), ' 向對方要清單中…'));
      try { wantRid = await S.requestHistory(d.id, ''); } catch (e) { U.toast(e.message, 'err'); }
    }
    function drawHist(msg) {
      if (!histFrom || msg.rid !== wantRid) return;
      const sel = new Set();
      hist.innerHTML = '';
      hist.append(h('div', { class: 'row-flex' }, h('h2', { style: { flex: 1, margin: 0 } }, '🕘 ' + histFrom.name + ' 的歷史（' + msg.items.length + ' 筆）'),
        h('button', { class: 'small', onclick: () => hist.classList.add('hide') }, '✕')),
      h('p', { class: 'hint small' }, '勾選要的項目按「拿過來」，對方會把內容傳到這台（敏感資訊不會出現在清單）。'));
      const box = h('div', { class: 'items', style: { maxHeight: '320px', overflow: 'auto' } });
      msg.items.forEach((x) => box.append(h('label', { class: 'citem' }, h('input', { type: 'checkbox', onchange: (e) => (e.target.checked ? sel.add(x.id) : sel.delete(x.id)) }),
        h('div', { class: 'ic' }, F.KIND[x.kind]), h('div', { class: 'tx' }, h('p', {}, x.preview), h('small', {}, h('span', {}, F.ago(x.created_at)), x.category ? h('span', { class: 'pill' }, x.category) : null)))));
      hist.append(box, h('div', { class: 'acts' }, h('button', { class: 'primary', onclick: async () => {
        if (!sel.size) return U.toast('請先勾選', 'err');
        try { await S.pull(histFrom.id, [...sel]); U.toast('已請對方傳送 ' + sel.size + ' 筆', 'ok'); } catch (e) { U.toast(e.message, 'err'); }
      } }, '📥 拿過來')));
    }

    function drawSim() {
      sim.innerHTML = '';
      sim.append(h('h2', {}, '🧪 虛擬 iPhone（練習用）'),
        h('p', { class: 'hint' }, '不用第二台裝置也能練習：開啟後，你複製或按「傳送」的內容會傳給虛擬 iPhone；也可以讓它傳一筆過來，看看收到時的樣子。'),
        h('div', { class: 'acts' },
          S.sim ? h('button', { onclick: () => S.simStop() }, '關閉虛擬 iPhone') : h('button', { class: 'primary', id: 'btnSim', onclick: () => S.simStart() }, '📱 開啟虛擬 iPhone'),
          h('button', { id: 'btnSimSend', onclick: () => S.simSend().catch((e) => U.toast(e.message, 'err')) }, '📨 讓虛擬 iPhone 傳一筆過來')));
    }

    function drawOpts() {
      const o = S.opts;
      const ck = (k, label) => h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: o[k] !== false, onchange: (e) => S.saveOpts({ [k]: e.target.checked }) }), ' ' + label);
      opts.innerHTML = '';
      opts.append(h('h2', {}, '⚙️ 同步選項（這台）'), h('div', { class: 'form' },
        ck('auto', '自動同步：這台一複製，就傳到所有在線裝置（敏感資訊不會自動傳）'),
        ck('apply', '收到時直接放進這台的剪貼簿（關閉則只存進歷史）'),
        h('div', { class: 'row-flex' }, h('span', {}, '接收：'), ck('text', '文字'), ck('image', '圖片'), ck('file', '檔案')),
        h('label', {}, '單筆上限（MB）', h('input', { type: 'number', min: 1, max: 200, value: o.maxMB || 30, style: { width: '90px' }, onchange: (e) => S.saveOpts({ maxMB: Number(e.target.value) || 30 }) }))),
      P.android ? h('p', { class: 'hint small' }, 'Android App：複製東西後切回這個 App（或用「分享」送進來）就會自動記錄並傳給已配對的裝置；收到的文字、圖片會直接放進手機剪貼簿。') : P.native ? h('p', { class: 'hint small' }, 'iPhone／iPad App：複製東西後回到這個 App 就會自動記錄並傳給已配對的裝置；收到的文字、圖片會直接放進 iPhone 剪貼簿。') : !P.desktop ? h('p', { class: 'hint small' }, '線上版與手機版：瀏覽器不允許網頁在背景偷看剪貼簿，所以要在首頁按「讀取剪貼簿」或貼上；收到的內容按一下就能複製。') : null);
    }

    function drawLog() {
      logCard.innerHTML = '';
      logCard.append(h('h2', {}, '📜 即時紀錄'), h('div', { class: 'log', id: 'syncLogList' },
        S.logs.length ? S.logs.slice(0, 80).map((l) => h('div', { class: l.cls }, h('small', { class: 'muted' }, l.at + ' '), l.text)) : h('div', { class: 'muted' }, '目前沒有紀錄')));
    }
    async function drawXfer() {
      const rows = await P.get('transfers').catch(() => []);
      xfer.innerHTML = '';
      xfer.append(h('h2', {}, '📦 互傳紀錄'), rows.length ? h('table', { class: 'grid' },
        h('thead', {}, h('tr', {}, h('th', {}, '時間'), h('th', {}, '方向'), h('th', {}, '裝置'), h('th', {}, '內容'))),
        h('tbody', {}, ...rows.slice(0, 50).map((r) => h('tr', {}, h('td', {}, F.ago(r.at || r.created_at)), h('td', {}, r.dir === 'in' ? '📥 收到' : '📤 傳出'),
          h('td', {}, r.peer), h('td', {}, F.KIND[r.kind] + ' ' + (r.preview || '').slice(0, 40)))))) : h('p', { class: 'hint' }, '還沒有互傳紀錄'));
    }

    drawStatus(); drawPair(); drawSim(); drawOpts(); drawLog();
    await drawDevs(); drawXfer();
    if (off) off();
    off = S.on((t, d) => {
      if (t === 'state' || t === 'group') { drawStatus(); drawPair(); drawDevs(); }
      else if (t === 'roster') { drawStatus(); drawDevs(); drawSim(); }
      else if (t === 'invite') drawPair();
      else if (t === 'opts') drawOpts();
      else if (t === 'log') drawLog();
      else if (t === 'hist') drawHist(d);
      else if (t === 'received' || t === 'paired') { drawXfer(); drawDevs(); }
    });
    clearInterval(tick);
    tick = setInterval(() => {
      const el = document.getElementById('inviteLeft');
      if (el && S.invite) { const left = Math.max(0, Math.round((S.invite.expires - Date.now()) / 1000)); el.textContent = '有效時間 ' + Math.floor(left / 60) + ' 分 ' + (left % 60) + ' 秒；只能用一次，輸錯 5 次自動作廢。'; }
    }, 1000);
  }

  global.App.register('sync', { render, leave: () => { if (off) { off(); off = null; } clearInterval(tick); }, refresh: () => global.App.go('sync') });
})(window);
