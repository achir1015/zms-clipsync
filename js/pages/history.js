/* 剪貼簿歷史：左邊篩選（種類、釘選、來源、分類）、中間清單（搜尋、多選）、右邊內容與動作 */
(function (global) {
  'use strict';
  const { h } = global.UI;
  const P = global.Platform;
  const F = global.F;
  const U = global.UI;

  let filt = { q: '', kind: '', flag: '', source: '', category: '' };
  let items = [], cur = null, picked = new Set(), off = null, cats = [];

  async function render(main, arg) {
    picked = new Set();
    const side = h('div', { class: 'side', id: 'histSide' });
    const search = h('input', { type: 'search', id: 'histSearch', placeholder: '🔍 搜尋文字、檔名、來源、標籤…', value: filt.q });
    const listBox = h('div', { class: 'items', id: 'histItems' });
    const countEl = h('small', { class: 'muted' });
    const bulk = h('div', { class: 'row-flex small hide', id: 'histBulk' });
    const detail = h('div', { class: 'detail card', id: 'histDetail' }, h('div', { class: 'empty' }, h('div', { class: 'big' }, '👈'), '點左邊的一筆看完整內容'));
    main.append(h('div', { class: 'hist' }, side, h('div', { class: 'clist card' }, h('div', { class: 'bar' }, search, countEl), bulk, listBox), detail));

    let t = null;
    search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { filt.q = search.value.trim(); load(); }, 200); });

    async function drawSide() {
      const c = await P.get('categories').catch(() => ({ items: [], none: 0 }));
      cats = c.items || [];
      side.innerHTML = '';
      const btn = (label, key, val, n) => h('button', { class: filt[key] === val && (key !== '' ) ? 'on' : '', onclick: () => { filt = Object.assign({}, filt, { kind: '', flag: '', source: '', category: '' }, val === null ? {} : { [key]: val }); drawSide(); load(); } },
        label, n != null ? h('small', {}, String(n)) : null);
      const all = !filt.kind && !filt.flag && !filt.source && !filt.category;
      side.append(
        h('div', { class: 'grp' }, h('b', {}, '全部'),
          h('button', { class: all ? 'on' : '', onclick: () => { filt = { q: filt.q, kind: '', flag: '', source: '', category: '' }; drawSide(); load(); } }, '📋 全部歷史'),
          btn('📌 釘選', 'flag', 'pinned'), btn('⭐ 我的最愛', 'flag', 'fav'), btn('🔒 敏感資訊', 'flag', 'sensitive'), P.desktop ? btn('🏢 公司共用素材', 'flag', 'shared') : null),
        h('div', { class: 'grp' }, h('b', {}, '種類'), btn('📝 文字', 'kind', 'text'), btn('🖼 圖片', 'kind', 'image'), btn('📁 檔案', 'kind', 'file')),
        h('div', { class: 'grp' }, h('b', {}, '來源'), btn('💻 這台複製的', 'source', 'local'), btn('🔄 別台傳來的', 'source', 'remote')),
        h('div', { class: 'grp' }, h('b', {}, '分類'), ...cats.map((x) => btn('🏷 ' + x.name, 'category', x.name, x.n)), btn('（未分類）', 'category', '（未分類）', c.none),
          P.can('CLIP', 1) ? h('button', { class: 'small', onclick: editCats }, '✏️ 管理分類') : null));
    }

    async function load() {
      const r = await P.api('clips', Object.assign({ limit: 300 }, filt));
      items = r.items;
      countEl.textContent = '共 ' + r.total + ' 筆' + (r.total > items.length ? '（顯示最新 ' + items.length + ' 筆）' : '');
      drawList();
    }
    function drawList() {
      listBox.innerHTML = '';
      if (!items.length) {
        listBox.append(h('div', { class: 'empty' }, h('div', { class: 'big' }, '📭'), filt.q ? '找不到「' + filt.q + '」' : '這裡還沒有東西。複製任何內容就會記錄；也可以到「系統 → 虛擬範例」建立練習資料。'));
      }
      items.forEach((c) => {
        const cb = h('input', { type: 'checkbox', checked: picked.has(c.id), onclick: (e) => { e.stopPropagation(); if (e.target.checked) picked.add(c.id); else picked.delete(c.id); drawBulk(); } });
        listBox.append(h('div', { class: 'citem' + (cur && cur.id === c.id ? ' on' : ''), 'data-id': c.id, onclick: () => show(c.id) },
          cb, h('div', { class: 'ic' }, F.KIND[c.kind]),
          h('div', { class: 'tx' }, global.App.clipThumb(c), h('p', {}, (c.sensitive ? '🔒 ' : '') + c.preview),
            h('small', {}, h('span', {}, F.ago(c.created_at)), c.source && c.source !== '本機' ? h('span', { class: 'pill run' }, '來自 ' + c.source) : null,
              c.category ? h('span', { class: 'pill' }, c.category) : null, !c.uid ? h('span', { class: 'pill ok' }, '共用') : null, c.app ? h('span', {}, c.app) : null)),
          h('div', { class: 'fl' }, c.pinned ? '📌' : '', c.fav ? '⭐' : '')));
      });
      global.App.fillThumbs(listBox);
      drawBulk();
    }
    function drawBulk() {
      bulk.innerHTML = '';
      bulk.classList.toggle('hide', !picked.size);
      if (!picked.size) return;
      bulk.append(h('b', {}, '已選 ' + picked.size + ' 筆'),
        P.can('AI', 1) ? h('button', { class: 'small primary', onclick: () => global.App.go('ai', { ids: [...picked] }) }, '🤖 交給 AI 彙整') : null,
        P.can('SYNC', 1) ? h('button', { class: 'small', onclick: () => sendMany([...picked]) }, '📤 傳到其他裝置') : null,
        h('button', { class: 'small', onclick: () => setCat([...picked]) }, '🏷 設分類'),
        h('button', { class: 'small danger', onclick: () => del([...picked]) }, '🗑 刪除'),
        h('button', { class: 'small', onclick: () => { picked.clear(); drawList(); } }, '取消選取'));
    }

    async function show(id) {
      let c;
      try { c = await P.api('clip_get', { id }); } catch (e) { U.toast(e.message, 'err'); return; }
      cur = c;
      U.$$('.citem', listBox).forEach((x) => x.classList.toggle('on', Number(x.dataset.id) === id));
      detail.innerHTML = '';
      let body;
      if (c.kind === 'text') {
        const ta = h('textarea', { class: 'content', id: 'histText', rows: 12 }, c.text || '');
        let hidden = !!c.sensitive;
        const pre = h('pre', { class: 'content' }, hidden ? c.preview + '\n\n（敏感資訊已遮住）' : c.text || '');
        const editing = { on: false };
        const box = h('div', {}, pre);
        body = h('div', {}, box, h('div', { class: 'acts' },
          c.sensitive ? h('button', { class: 'small', onclick: (e) => { hidden = !hidden; pre.textContent = hidden ? c.preview : c.text; e.target.textContent = hidden ? '👁 顯示內容' : '🙈 遮住'; } }, '👁 顯示內容') : null,
          h('button', { class: 'small', onclick: async (e) => {
            if (!editing.on) { editing.on = true; box.innerHTML = ''; box.append(ta); ta.focus(); e.target.textContent = '💾 儲存修改'; return; }
            try { await P.api('clip_update', { id: c.id, text: ta.value }); U.toast('已儲存', 'ok'); load(); show(c.id); } catch (er) { U.toast(er.message, 'err'); }
          } }, '✏️ 編輯文字'),
          ...global.AI.TOOLS.slice(0, 4).map((tl) => h('button', { class: 'small', title: '免費小工具，不用 AI', onclick: async () => {
            try { const out = await tl.run(c.text || ''); if (tl.info) return U.toast(out, 'ok'); await P.copyText(out); U.toast('「' + tl.name + '」結果已複製到剪貼簿', 'ok'); } catch (er) { U.toast(er.message, 'err'); }
          } }, tl.name))));
      } else if (c.kind === 'image') {
        const img = h('img', { class: 'big', alt: c.preview });
        if (P.desktop) img.src = P.mediaUrl(c.id); else P.mediaBlob(c.id).then((b) => { img.src = URL.createObjectURL(b); }).catch(() => 0);
        body = h('div', {}, img);
      } else {
        body = h('div', {}, h('table', { class: 'grid' }, h('tbody', {}, ...(c.files || []).map((f) => h('tr', {},
          h('td', {}, '📄 ' + f.name), h('td', { class: 'num' }, F.size ? F.size(f.size) : f.size + ' B'), h('td', {}, f.exists ? '' : h('span', { class: 'pill' }, '已不在原處')))))),
          c.can_send === false ? h('p', { class: 'hint' }, '這筆檔案太大，沒有存副本（上限在「系統 → 一般設定」），只記錄原始位置；原檔搬走後就無法再貼上或傳送。') : null);
      }
      const catSel = h('select', { onchange: () => upd({ category: catSel.value }) }, h('option', { value: '' }, '（未分類）'), ...cats.map((x) => h('option', { value: x.name, selected: x.name === c.category }, x.name)));
      const tags = h('input', { value: c.tags || '', placeholder: '標籤，用逗號分開', onchange: () => upd({ tags: tags.value }) });
      const note = h('input', { value: c.note || '', placeholder: '備註（例如這段要用在哪裡）', onchange: () => upd({ note: note.value }) });
      async function upd(o) { try { await P.api('clip_update', Object.assign({ id: c.id }, o)); U.toast('已更新', 'ok'); load(); drawSide(); } catch (e) { U.toast(e.message, 'err'); } }
      detail.append(
        h('div', { class: 'row-flex' }, h('h2', { style: { margin: 0, flex: 1 } }, F.KIND[c.kind] + ' ' + F.KIND_NAME[c.kind]),
          h('button', { class: c.pinned ? 'primary small' : 'small', onclick: () => upd({ pinned: c.pinned ? 0 : 1 }).then(() => show(c.id)) }, c.pinned ? '📌 已釘選' : '📌 釘選'),
          h('button', { class: c.fav ? 'primary small' : 'small', onclick: () => upd({ fav: c.fav ? 0 : 1 }).then(() => show(c.id)) }, c.fav ? '⭐ 已加入' : '⭐ 最愛')),
        h('div', { class: 'acts' },
          h('button', { class: 'primary', id: 'histCopy', onclick: () => copy(c, false) }, '📋 複製'),
          P.desktop ? h('button', { onclick: () => copy(c, true), title: '縮小這個視窗，貼到剛才使用的程式' }, '⚡ 貼到剛才的程式') : null,
          P.can('SYNC', 1) ? h('button', { id: 'histSend', onclick: () => sendTo(c) }, '📤 傳到其他裝置') : null,
          P.can('AI', 1) ? h('button', { onclick: () => global.App.go('ai', { ids: [c.id] }) }, '🤖 AI 助秘') : null,
          h('button', { onclick: () => saveOut(c) }, '💾 另存'),
          h('button', { class: 'danger', onclick: () => del([c.id]) }, '🗑 刪除')),
        body,
        h('div', { class: 'form' }, h('label', {}, '分類', catSel), h('label', {}, '標籤', tags), h('label', {}, '備註', note),
          h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: !!c.sensitive, onchange: (e) => upd({ sensitive: e.target.checked ? 1 : 0 }) }), ' 標記為敏感資訊（清單遮住、不自動同步）'),
          P.can('CLIP', 2) ? h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: !c.uid, onchange: (e) => upd({ shared: e.target.checked ? 1 : 0 }) }), ' 設為公司共用素材（同事都看得到）') : null),
        h('div', { class: 'meta' },
          h('span', {}, '時間'), h('span', {}, c.created_at), h('span', {}, '來源'), h('span', {}, c.source || '本機'),
          h('span', {}, '程式'), h('span', {}, c.app || '—'), h('span', {}, '大小'), h('span', {}, (F.size ? F.size(c.size) : c.size) + (c.width ? '（' + c.width + '×' + c.height + '）' : '')),
          h('span', {}, '使用次數'), h('span', {}, String(c.use_count || 0)), h('span', {}, '傳出'), h('span', {}, c.sent ? '已傳 ' + c.sent + ' 次' : '還沒傳')));
    }

    async function copy(c, paste) {
      try { await P.copyClip(c, { paste }); if (!paste) U.toast('已複製，可以到任何程式貼上', 'ok'); } catch (e) { U.toast(e.message, 'err'); }
    }
    function pickDevice(title) {
      const S = global.Sync;
      const devs = [...S.peers.values()].filter((p) => p.online);
      return new Promise((res) => {
        if (!devs.length) { U.toast('沒有在線上的裝置。請先到「多機互傳」配對，或開啟虛擬 iPhone 練習。', 'err'); res(null); return; }
        const close = U.dialog({ title, body: h('div', { class: 'devs' },
          h('button', { class: 'dev on', onclick: () => { close(); res(''); } }, h('div', { class: 'nm' }, h('span', { class: 'ic' }, '📡'), '全部在線裝置（' + devs.length + ' 台）')),
          ...devs.map((d) => h('button', { class: 'dev', onclick: () => { close(); res(d.id); } }, h('div', { class: 'nm' }, h('span', { class: 'ic' }, F.PLAT[d.platform] || '💻'), d.name)))),
        buttons: [{ text: '取消' }], onClose: () => res(null) });
      });
    }
    async function sendTo(c) {
      const to = await pickDevice('傳到哪一台？');
      if (to === null) return;
      try { await global.Sync.sendClip(c.id, to, 'send'); U.toast('已傳送', 'ok'); } catch (e) { U.toast(e.message, 'err'); }
    }
    async function sendMany(ids) {
      const to = await pickDevice('把 ' + ids.length + ' 筆傳到哪一台？');
      if (to === null) return;
      let ok = 0;
      for (const id of ids) { try { await global.Sync.sendClip(id, to, 'send'); ok++; } catch (e) { U.toast(e.message, 'err'); } }
      U.toast('已傳送 ' + ok + ' 筆', 'ok');
    }
    async function saveOut(c) {
      try {
        if (P.desktop) { const r = await P.api('clip_export', { id: c.id }); U.toast('已存到 ' + r.paths[0], 'ok'); return; }
        if (c.kind === 'text') return P.saveText(c.text || '', '文字-' + c.id + '.txt', 'text/plain');
        const b = await P.mediaBlob(c.id);
        await P.saveBlob(b, c.kind === 'image' ? '圖片-' + c.id + '.png' : ((c.files || [])[0] || {}).name || '檔案-' + c.id);
      } catch (e) { U.toast(e.message, 'err'); }
    }
    async function del(ids) {
      if (!(await U.confirm('刪除 ' + ids.length + ' 筆剪貼簿歷史？（圖片與檔案副本一起刪除）'))) return;
      try { const r = await P.api('clip_delete', { ids }); U.toast('已刪除 ' + r.n + ' 筆', 'ok'); picked.clear(); cur = null; detail.innerHTML = ''; load(); drawSide(); } catch (e) { U.toast(e.message, 'err'); }
    }
    async function setCat(ids) {
      const sel = h('select', {}, h('option', { value: '' }, '（未分類）'), ...cats.map((x) => h('option', { value: x.name }, x.name)));
      U.dialog({ title: '設定分類（' + ids.length + ' 筆）', body: h('div', { class: 'form' }, sel), buttons: [{ text: '取消' }, { text: '套用', cls: 'primary', onclick: async () => {
        for (const id of ids) await P.api('clip_update', { id, category: sel.value }).catch(() => 0);
        U.toast('已設定', 'ok'); load(); drawSide();
      } }] });
    }
    async function editCats() {
      const box = h('div', {});
      const draw = async () => {
        const c = await P.get('categories');
        box.innerHTML = '';
        c.items.forEach((x) => box.append(h('div', { class: 'row-flex' }, h('span', { style: { flex: 1 } }, '🏷 ' + x.name + '（' + (x.n || 0) + '）'),
          h('button', { class: 'small', onclick: async () => { const n = await U.prompt('新名稱', x.name); if (n) { await P.api('category_save', { name: n, old: x.name }).catch((e) => U.toast(e.message, 'err')); draw(); } } }, '改名'),
          h('button', { class: 'small danger', onclick: async () => { if (await U.confirm('刪除分類「' + x.name + '」？（內容不會刪，只變成未分類）')) { await P.api('category_delete', { name: x.name }).catch((e) => U.toast(e.message, 'err')); draw(); } } }, '刪除'))));
        box.append(h('button', { class: 'small primary', onclick: async () => { const n = await U.prompt('新分類名稱', ''); if (n) { await P.api('category_save', { name: n }).catch((e) => U.toast(e.message, 'err')); draw(); } } }, '＋ 新增分類'));
      };
      await draw();
      U.dialog({ title: '管理分類', body: box, buttons: [{ text: '完成', onclick: () => { drawSide(); } }] });
    }

    if (off) off();
    off = global.App.onClip((ev) => { if (ev.type === 'clip') load(); });
    await drawSide();
    await load();
    if (arg && arg.id) show(arg.id);
  }

  global.App.register('history', { render, leave: () => { if (off) { off(); off = null; } }, refresh: () => global.App.go('history') });
})(window);
