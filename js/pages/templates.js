/* 範本：常用片語、簽名檔、回覆語，一鍵複製（{日期}{民國日期}{時間}{公司}{姓名} 自動帶入） */
(function (global) {
  'use strict';
  const { h } = global.UI;
  const P = global.Platform;
  const U = global.UI;

  async function render(main) {
    const box = h('div', { class: 'tpls', id: 'tplList' });
    const q = h('input', { type: 'search', placeholder: '🔍 搜尋範本', style: { maxWidth: '260px' } });
    let rows = [];
    main.append(h('div', { class: 'card' },
      h('div', { class: 'row-flex' }, h('h2', { style: { margin: 0, flex: 1 } }, '🧩 範本'), q, h('button', { class: 'primary', id: 'tplAdd', onclick: () => edit(null) }, '＋ 新增範本')),
      h('p', { class: 'hint' }, '常打的字存成範本，按「複製」就能貼到任何程式；在快速貼上視窗輸入關鍵字也找得到。內容可以放 {日期}、{民國日期}、{時間}、{公司}、{姓名}，使用時自動換成當下的值。')), box);
    q.addEventListener('input', draw);

    async function load() { rows = await P.get('templates'); draw(); }
    function draw() {
      const k = q.value.trim();
      box.innerHTML = '';
      const list = rows.filter((t) => !k || (t.name + t.body + t.category).includes(k));
      if (!list.length) box.append(h('div', { class: 'empty' }, '沒有範本'));
      list.forEach((t) => box.append(h('div', { class: 'tpl card' },
        h('div', { class: 'row-flex' }, h('b', { style: { flex: 1 } }, t.name), t.category ? h('span', { class: 'pill' }, t.category) : null,
          t.shared || !t.uid ? h('span', { class: 'pill ok' }, '共用') : null),
        h('pre', {}, t.body),
        h('div', { class: 'acts' },
          h('button', { class: 'primary small', onclick: () => use(t, false) }, '📋 複製'),
          P.desktop ? h('button', { class: 'small', onclick: () => use(t, true) }, '⚡ 貼到剛才的程式') : null,
          canEdit(t) ? h('button', { class: 'small', onclick: () => edit(t) }, '✏️ 編輯') : null,
          canEdit(t) ? h('button', { class: 'small danger', onclick: async () => { if (await U.confirm('刪除範本「' + t.name + '」？')) { await P.api('template_delete', { id: t.id }).catch((e) => U.toast(e.message, 'err')); load(); } } }, '🗑') : null,
          h('small', { class: 'muted' }, '用過 ' + (t.use_count || 0) + ' 次')))));
    }
    const canEdit = (t) => (P.desktop ? t.uid === P.user.uid || P.can('CLIP', 2) : true);
    async function use(t, paste) {
      try {
        const r = await P.api('template_use', { id: t.id, paste });
        if (!P.desktop) { if (P.native) await P.nativeWriteText(r.text); else await navigator.clipboard.writeText(r.text); }
        if (!paste) U.toast('已複製：' + r.text.slice(0, 30), 'ok');
        load();
      } catch (e) { U.toast(e.message, 'err'); }
    }
    function edit(t) {
      const name = h('input', { value: t ? t.name : '', placeholder: '範本名稱' });
      const cat = h('input', { value: t ? t.category : '', placeholder: '分類（可空白）' });
      const body = h('textarea', { rows: 8, style: { width: '100%' } }, t ? t.body : '');
      const shared = h('input', { type: 'checkbox', checked: !!(t && t.shared) });
      const ins = (s) => h('button', { class: 'small', onclick: () => { const p = body.selectionStart; body.value = body.value.slice(0, p) + s + body.value.slice(body.selectionEnd); body.focus(); } }, s);
      U.dialog({ title: t ? '編輯範本' : '新增範本', width: '560px', body: h('div', { class: 'form' }, name, cat, body,
        h('div', { class: 'row-flex' }, h('span', { class: 'small' }, '插入：'), ins('{日期}'), ins('{民國日期}'), ins('{時間}'), ins('{公司}'), ins('{姓名}')),
        P.can('CLIP', 2) ? h('label', { class: 'small' }, shared, ' 全公司共用') : null),
      buttons: [{ text: '取消' }, { text: '儲存', cls: 'primary', onclick: async () => {
        try { await P.api('template_save', { id: t ? t.id : 0, name: name.value, body: body.value, category: cat.value, shared: shared.checked }); U.toast('已儲存', 'ok'); load(); } catch (e) { U.toast(e.message, 'err'); return false; }
      } }] });
    }
    await load();
  }

  global.App.register('templates', { render });
})(window);
