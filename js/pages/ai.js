/* AI 助秘畫面：選素材（剪貼簿歷史多選或直接貼上）→ 點動作 → 結果可複製、存回歷史、貼到剛才的程式 */
(function (global) {
  'use strict';
  const { h } = global.UI;
  const P = global.Platform;
  const F = global.F;
  const U = global.UI;
  let srcIds = [];

  async function render(main, arg) {
    if (arg && arg.ids) srcIds = arg.ids.slice(0, 20);
    const st = await P.get('ai_settings').catch((e) => ({ error: e.message }));
    const srcBox = h('div', { class: 'ai-src', id: 'aiSrc' });
    const extra = h('textarea', { id: 'aiExtra', rows: 4, style: { width: '100%' }, placeholder: '也可以直接把要處理的文字貼在這裡' });
    const ask = h('input', { id: 'aiAsk', placeholder: '自由提問：例如「把這段改成 30 字以內的影片字幕」', style: { width: '100%' } });
    const out = h('div', { class: 'ai-out', id: 'aiOut' }, h('div', { class: 'muted' }, '結果會顯示在這裡'));
    const outActs = h('div', { class: 'acts hide', id: 'aiOutActs' });
    const provSel = h('select', { id: 'aiProv' }, h('option', { value: 'claude' }, 'Claude（雲端，最聰明）'), h('option', { value: 'ollama' }, '本機 Ollama（免費、不上網）'));
    provSel.value = st.provider || 'claude';
    let srcItems = [], busy = false, lastText = '';

    async function loadSrc() {
      srcItems = [];
      for (const id of srcIds) { try { srcItems.push(await P.api('clip_get', { id })); } catch (e) { /* 已刪除 */ } }
      drawSrc();
    }
    function drawSrc() {
      srcBox.innerHTML = '';
      if (!srcItems.length) srcBox.append(h('p', { class: 'hint' }, '還沒選素材。按「從歷史挑選」，或在剪貼簿歷史勾選多筆後按「交給 AI 彙整」。'));
      srcItems.forEach((c) => {
        const el = h('div', { class: 's' }, h('span', {}, F.KIND[c.kind]),
          c.kind === 'image' ? global.App.clipThumb(c) : null,
          h('p', {}, (c.kind === 'text' ? (c.sensitive ? c.preview : c.text || '') : c.preview).slice(0, 200)),
          h('button', { class: 'small', onclick: () => { srcIds = srcIds.filter((x) => x !== c.id); srcItems = srcItems.filter((x) => x !== c); drawSrc(); } }, '✕'));
        srcBox.append(el);
      });
      global.App.fillThumbs(srcBox);
    }
    async function pickFromHistory() {
      const r = await P.api('clips', { limit: 60 });
      const sel = new Set(srcIds);
      const box = h('div', { style: { maxHeight: '60vh', overflow: 'auto' } }, ...r.items.filter((x) => x.kind !== 'file').map((x) => h('label', { class: 'citem' },
        h('input', { type: 'checkbox', checked: sel.has(x.id), onchange: (e) => (e.target.checked ? sel.add(x.id) : sel.delete(x.id)) }),
        h('div', { class: 'ic' }, F.KIND[x.kind]), h('div', { class: 'tx' }, h('p', {}, x.preview), h('small', {}, F.ago(x.created_at))))));
      U.dialog({ title: '挑選素材（可多選）', body: box, width: '620px', buttons: [{ text: '取消' }, { text: '確定', cls: 'primary', onclick: () => { srcIds = [...sel].slice(0, 20); loadSrc(); } }] });
    }

    async function run(act) {
      if (busy) return;
      const texts = srcItems.filter((c) => c.kind === 'text').map((c) => c.text || '');
      if (extra.value.trim()) texts.push(extra.value);
      const images = srcItems.filter((c) => c.kind === 'image').map((c) => c.id);
      if (act.image && !images.length) return U.toast('「看圖說明」要先挑一張圖片', 'err');
      busy = true;
      out.innerHTML = ''; out.append(h('div', { class: 'muted' }, h('span', { class: 'spin' }), ' AI 助秘「' + act.name + '」處理中…'));
      outActs.classList.add('hide');
      try {
        const r = await global.AI.run(act.id, { texts, images, ask: ask.value, provider: provSel.value });
        lastText = r.text || '';
        out.innerHTML = ''; out.append(h('pre', {}, lastText), h('small', { class: 'muted' }, (r.provider === 'ollama' ? '本機 ' : '') + (r.model || '') + (r.usage ? '・輸入 ' + r.usage.in + '／輸出 ' + r.usage.out + ' 詞元' : '')));
        outActs.classList.remove('hide');
      } catch (e) {
        out.innerHTML = ''; out.append(h('div', { class: 'err-msg' }, e.message));
        if (/金鑰|key/i.test(e.message)) out.append(h('p', { class: 'hint' }, '請到「系統 → AI 設定」輸入 Claude API 金鑰，或改用免費的本機 Ollama。'));
      }
      busy = false;
    }
    outActs.append(
      h('button', { class: 'primary', onclick: async () => { await P.copyText(lastText); U.toast('已複製', 'ok'); } }, '📋 複製結果'),
      P.desktop ? h('button', { onclick: () => P.api('text_copy', { text: lastText, paste: true }).catch((e) => U.toast(e.message, 'err')) }, '⚡ 貼到剛才的程式') : null,
      h('button', { onclick: async () => { try { await P.api('text_copy', { text: lastText, save: true, copy: false, source: 'AI 助秘' }); U.toast('已存成一筆剪貼簿歷史', 'ok'); } catch (e) { U.toast(e.message, 'err'); } } }, '💾 存進歷史'),
      h('button', { onclick: () => { extra.value = lastText; srcIds = []; srcItems = []; drawSrc(); U.toast('結果已放到素材區，可以再接著處理', 'ok'); } }, '↩ 拿結果再處理'));

    const acts = h('div', { class: 'ai-acts', id: 'aiActs' }, ...global.AI.ACTIONS.filter((a) => a.id !== 'ask').map((a) =>
      h('button', { onclick: () => run(a), title: a.prompt }, h('b', {}, a.icon + ' ' + a.name), h('small', {}, a.desc))));
    const tools = h('div', { class: 'row-flex' }, ...global.AI.TOOLS.map((t) => h('button', { class: 'small', onclick: async () => {
      const src = lastText && !outActs.classList.contains('hide') ? lastText : extra.value || srcItems.filter((c) => c.kind === 'text').map((c) => c.text).join('\n');
      if (!src) return U.toast('沒有文字可以處理', 'err');
      try {
        const r = await t.run(src);
        if (t.info) return U.toast(r, 'ok');
        lastText = r; out.innerHTML = ''; out.append(h('pre', {}, r), h('small', { class: 'muted' }, '免費小工具：' + t.name)); outActs.classList.remove('hide');
      } catch (e) { U.toast(e.message, 'err'); }
    } }, t.name)));

    const histBox = h('div', {});
    async function drawHistory() {
      const rows = await P.get('ai_history').catch(() => []);
      histBox.innerHTML = '';
      if (!rows.length) return histBox.append(h('p', { class: 'hint' }, '還沒有紀錄'));
      rows.slice(0, 20).forEach((r) => histBox.append(h('div', { class: 'citem', onclick: () => { lastText = r.output || ''; out.innerHTML = ''; out.append(h('pre', {}, lastText)); outActs.classList.remove('hide'); } },
        h('div', { class: 'ic' }, '🤖'), h('div', { class: 'tx' }, h('p', {}, r.action + '：' + (r.output || '').slice(0, 60)), h('small', {}, r.at + '・' + r.model)))));
    }

    main.append(h('div', { class: 'grid2' },
      h('div', {},
        h('div', { class: 'card' }, h('h2', {}, '① 素材'), srcBox, h('div', { class: 'acts' }, h('button', { onclick: pickFromHistory }, '📋 從歷史挑選'), srcItems.length ? null : null), extra),
        h('div', { class: 'card' }, h('h2', {}, '② 要 AI 助秘做什麼'), acts,
          h('div', { class: 'row-flex', style: { marginTop: '8px' } }, ask, h('button', { class: 'primary', onclick: () => run(global.AI.ACTIONS.find((a) => a.id === 'ask')) }, '💬 送出')),
          h('div', { class: 'row-flex', style: { marginTop: '8px' } }, h('span', { class: 'small' }, '使用：'), provSel,
            st.error ? h('span', { class: 'err-msg small' }, st.error) : provSel.value === 'claude' && !st.has_key ? h('span', { class: 'err-msg small' }, '尚未設定 Claude 金鑰（系統 → AI 設定）') : null)),
        h('div', { class: 'card' }, h('h3', {}, '🧰 免費小工具（不用 AI、不用網路）'), tools)),
      h('div', {},
        h('div', { class: 'card' }, h('h2', {}, '③ 結果'), out, outActs),
        h('div', { class: 'card' }, h('h3', {}, '🕘 最近的 AI 紀錄'), histBox))));
    await loadSrc();
    drawHistory();
  }

  global.App.register('ai', { render });
})(window);
