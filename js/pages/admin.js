/* 系統：關於與更新、一般設定（記錄規則、快速鍵、敏感資訊、同步）、AI 設定、虛擬範例、使用者與權限、公司與備份、操作紀錄 */
(function (global) {
  'use strict';
  const { h } = global.UI;
  const P = global.Platform;
  const UI = global.UI;

  const Page = {
    async render(main, arg) {
      this.main = main;
      const tabs = [['about', '關於與更新']];
      if (P.desktop || P.can('SYS', 1)) tabs.push(['general', '一般設定']);
      if (P.can('AI', 1)) tabs.push(['ai', 'AI 設定']);
      if (P.can('SYS', 2)) tabs.push(['demo', '虛擬範例']);
      if (!P.desktop) tabs.push(['company', '備份與還原']);
      if (P.desktop && P.can('SYS', 1)) tabs.push(['users', '使用者與權限'], ['company', '公司與備份'], ['audit', '操作紀錄']);
      this.bar = h('div', { class: 'subtabs' }, tabs.map(([k, t]) => h('button', { 'data-s': k, onclick: () => this.show(k) }, t)));
      this.body = h('div');
      main.append(this.bar, this.body);
      this.show(tabs.some((t) => t[0] === arg) ? arg : 'about');
    },
    show(k) {
      UI.$$('button', this.bar).forEach((b) => b.classList.toggle('on', b.dataset.s === k));
      this.body.innerHTML = '';
      Promise.resolve(this[k]()).catch((e) => this.card('載入失敗', h('p', { class: 'err-msg' }, e.message)));
    },
    card(title, ...kids) { const c = h('div', { class: 'card' }, h('h2', {}, title), ...kids); this.body.append(c); return c; },

    about() {
      this.card('資料助秘跨裝置同步剪貼簿',
        h('div', { class: 'about' }, h('img', { src: 'icons/icon-192.png', alt: '' }), h('div', {},
          h('p', {}, '版本 ', h('b', {}, global.CS_VERSION), '　', P.desktop ? '電腦版（內建 MariaDB 資料庫）' : P.mobileApp ? '手機版' : '線上版'),
          h('p', {}, '開發：吳玉柱 先生 與 Claude AI Opus 5.5'),
          h('p', { class: 'muted small' }, '功能設計參考 SyncClipboard、UniClipboard、CrossPaste、EcoPaste、CopyQ、PasteBar 等開源剪貼簿工具的概念，全部重新撰寫。裝置互傳使用 PeerJS／WebRTC（MIT），內容以 AES-GCM 加密；簡繁轉換使用 OpenCC（Apache-2.0）；AI 助秘使用 Claude API 或本機 Ollama。教學語音以 IndexTTS 依真人聲音樣本產生。'),
          h('p', { class: 'muted small' }, '支援平台：Windows 11、macOS、線上版（瀏覽器）、iPhone、iPad、Android。'))),
        h('div', { class: 'acts' },
          h('button', { class: 'primary', onclick: () => global.App.checkUpdate(true) }, '🔄 檢查更新'),
          P.desktop ? h('button', { onclick: async () => { try { await P.api('shortcut'); UI.toast('已在桌面建立捷徑', 'ok'); } catch (e) { UI.toast(e.message, 'err'); } } }, '🖥 建立桌面捷徑') : null,
          h('button', { onclick: () => { Object.keys(localStorage).filter((k) => k.startsWith('cs.guideSeen')).forEach((k) => localStorage.removeItem(k)); if (global.Guide) global.Guide.menu(); } }, '🔊 播放語音教學'),
          !P.desktop ? h('button', { onclick: () => P.openUrl('https://github.com/achir1015/zms-clipsync/releases/latest') }, '⬇ 下載電腦版') : null,
          P.web ? h('button', { onclick: () => P.openUrl('https://achir1015.github.io/zms-clipsync/ios/') }, '📱 iPhone／iPad 安裝') : null));
    },

    async general() {
      const c = await P.get('company');
      const o = c.options;
      const ro = !P.can('SYS', 2);
      const ck = (v) => h('input', { type: 'checkbox', checked: !!v, disabled: ro });
      const num = (v, min, max) => h('input', { type: 'number', min, max, value: v, style: { width: '100px' }, disabled: ro });
      const ct = ck(o.capture_text), ci = ck(o.capture_image), cf = ck(o.capture_file);
      const days = num(o.keep_days, 1, 3650), max = num(o.keep_max, 100, 100000), fmb = num(o.file_copy_mb, 0, 500), smb = num(o.sync_max_mb, 1, 500);
      const sens = h('select', { disabled: ro }, [['mark', '標記並遮住、不自動互傳（建議）'], ['skip', '完全不記錄'], ['off', '不檢查']].map(([k, t]) => h('option', { value: k, selected: o.sensitive === k }, t)));
      const skip = h('input', { value: o.skip_apps || '', disabled: ro });
      const kinds = String(o.sync_kinds || '').split(',');
      const kt = ck(kinds.includes('text')), ki = ck(kinds.includes('image')), kf = ck(kinds.includes('file'));
      const hk = h('select', { disabled: ro }, h('option', { value: '' }, '（不使用快速鍵）'), (c.hotkeys || []).map((x) => h('option', { value: x, selected: x === o.hotkey }, x.startsWith('（') ? x : P.keyLabel(x))));
      this.card(P.desktop ? '記錄規則（全公司共用）' : '記錄規則', ro ? h('p', { class: 'hint' }, '只有系統管理員可以修改。') : null,
        h('div', { class: 'form' },
          h('div', { class: 'row-flex' }, h('span', {}, '記錄：'), h('label', { class: 'small' }, ct, ' 文字'), h('label', { class: 'small' }, ci, ' 圖片'), h('label', { class: 'small' }, cf, ' 檔案')),
          h('label', {}, '保留天數（釘選、最愛不會刪） ', days), h('label', {}, '最多保留筆數 ', max),
          P.desktop ? h('label', {}, '複製檔案時，總大小幾 MB 以內存一份副本（之後才能互傳、原檔搬走也能貼） ', fmb) : null,
          h('label', {}, '敏感資訊（密碼、信用卡、身分證、API 金鑰） ', sens),
          P.desktop ? h('label', {}, '這些程式複製的內容不記錄（用逗號分開） ', skip) : null,
          P.desktop ? h('label', {}, '快速貼上的快速鍵 ', hk) : null,
          h('h3', {}, '互傳'),
          h('div', { class: 'row-flex' }, h('span', {}, '允許互傳：'), h('label', { class: 'small' }, kt, ' 文字'), h('label', { class: 'small' }, ki, ' 圖片'), h('label', { class: 'small' }, kf, ' 檔案')),
          h('label', {}, '單筆上限 MB ', smb)),
        h('p', { class: 'hint small' }, '密碼管理程式（KeePass、1Password、Bitwarden）標記「不要記錄」的內容，本程式一律不記錄。'),
        ro ? null : h('div', { class: 'acts' }, h('button', { class: 'primary', onclick: async () => {
          try {
            await P.api('company', { options: Object.assign({}, o, {
              capture_text: ct.checked, capture_image: ci.checked, capture_file: cf.checked, keep_days: +days.value || 90, keep_max: +max.value || 5000,
              file_copy_mb: +fmb.value || 0, sensitive: sens.value, skip_apps: skip.value.trim(), hotkey: hk.value, sync_max_mb: +smb.value || 30,
              sync_kinds: [kt.checked && 'text', ki.checked && 'image', kf.checked && 'file'].filter(Boolean).join(',') }) });
            if (P.desktop) P.state = await P.get('state');
            UI.toast('已儲存', 'ok');
            const e = P.state && P.state.hotkey && P.state.hotkey.error; if (e) UI.toast(e, 'err');
          } catch (e) { UI.toast(e.message, 'err'); }
        } }, '儲存')));
      if (P.desktop) {
        const st = await P.get('state');
        const btn = h('button', { onclick: async () => { const r = await P.api('watch', { on: !st.watching }); st.watching = r.watching; btn.textContent = r.watching ? '⏸ 暫停記錄' : '▶ 繼續記錄'; } }, st.watching ? '⏸ 暫停記錄' : '▶ 繼續記錄');
        this.card('這台電腦', h('p', { class: 'hint' }, '資料存在：' + c.data_dir), h('div', { class: 'acts' }, btn,
          h('button', { onclick: async () => { if (await UI.confirm('清除自己的剪貼簿歷史？（釘選的會保留）', '清除')) { const r = await P.api('clip_clear'); UI.toast('已清除 ' + r.n + ' 筆', 'ok'); } } }, '🧹 清除歷史（保留釘選）')));
      }
    },

    async ai() {
      const s = await P.get('ai_settings');
      const ro = !P.can('AI', 2);
      const prov = h('select', { disabled: ro }, h('option', { value: 'claude', selected: s.provider !== 'ollama' }, 'Claude API（雲端，自備金鑰）'), h('option', { value: 'ollama', selected: s.provider === 'ollama' }, '本機 Ollama（免費、不上網）'));
      const model = h('input', { value: s.model || 'claude-opus-5-5', disabled: ro });
      const key = h('input', { type: 'password', placeholder: s.has_key ? '已設定（要更換才輸入）' : '貼上 sk-ant- 開頭的金鑰', disabled: ro });
      const ourl = h('input', { value: s.ollama_url || 'http://127.0.0.1:11434', disabled: ro });
      const omodel = h('input', { value: s.ollama_model || 'qwen2.5:3b', list: 'ollamaList', disabled: ro });
      this.card('AI 設定', ro ? h('p', { class: 'hint' }, '只有 AI 助秘「維護」權限可以修改。') : null,
        h('div', { class: 'form' }, h('label', {}, '預設使用 ', prov),
          h('h3', {}, 'Claude'), h('label', {}, 'API 金鑰 ', key), h('label', {}, '模型 ', model),
          h('p', { class: 'hint small' }, P.desktop ? '金鑰加密存在公司資料庫，全公司共用；只送到 Anthropic 官方伺服器。' : '金鑰只存在這台裝置的瀏覽器裡，直接送到 Anthropic 官方伺服器。', ' 到 console.anthropic.com 申請。'),
          h('h3', {}, '本機 Ollama（免費）'), h('label', {}, '網址 ', ourl), h('label', {}, '模型 ', omodel),
          h('datalist', { id: 'ollamaList' }, (s.ollama_models || []).map((m) => h('option', { value: m }))),
          h('p', { class: 'hint small' }, (s.ollama_models || []).length ? '這台已安裝：' + s.ollama_models.join('、') : '沒偵測到 Ollama。到 ollama.com 下載安裝後，執行「ollama pull qwen2.5:3b」即可（小模型，筆電也跑得動）。')),
        ro ? null : h('div', { class: 'acts' }, h('button', { class: 'primary', onclick: async () => {
          const b = { ai_provider: prov.value, ai_model: model.value.trim(), ollama_url: ourl.value.trim(), ollama_model: omodel.value.trim() };
          if (key.value.trim()) b.key = key.value.trim();
          try { await P.api('ai_settings', b); UI.toast('已儲存', 'ok'); this.show('ai'); } catch (e) { UI.toast(e.message, 'err'); }
        } }, '儲存'),
        s.has_key ? h('button', { onclick: async () => { if (await UI.confirm('刪除 Claude 金鑰？')) { await P.api('ai_settings', { key: '' }); this.show('ai'); } } }, '刪除金鑰') : null));
    },

    demo() {
      const out = h('div', { class: 'hint' });
      this.card('虛擬範例（學習與測試用）',
        h('p', {}, '一鍵建立練習資料，所有功能都可以放心試：'),
        h('ul', {},
          h('li', {}, '12 段文字素材（會議紀錄、客戶地址、網址、程式碼、影片腳本草稿…），含 2 筆會被遮住的「敏感資訊」'),
          h('li', {}, '3 張練習圖片、1 筆檔案、公司共用素材'),
          h('li', {}, '4 台虛擬裝置（iPhone、iPad、Android、Mac）與互傳紀錄、AI 助秘紀錄'),
          P.desktop ? h('li', {}, '範例帳號：demo_user（一般使用者）、demo_boss（主管），密碼都是 ', h('code', {}, 'demo123')) : null,
          h('li', {}, '到「多機互傳」開啟「虛擬 iPhone」，不用第二台裝置也能練習收發')),
        h('div', { class: 'acts' },
          h('button', { class: 'primary', id: 'btnDemo', onclick: async (e) => {
            const b = e.currentTarget; b.disabled = true; out.textContent = '建立中…';
            try { const r = await P.api('demo_make'); out.textContent = '✅ 已建立 ' + r.clips + ' 筆剪貼簿、' + r.devices + ' 台虛擬裝置' + (r.users && r.users.length ? '，範例帳號 ' + r.users.join('、') + '（密碼 ' + r.password + '）' : '') + '。到「剪貼簿歷史」看看吧！'; }
            catch (er) { out.textContent = ''; UI.toast(er.message, 'err'); }
            b.disabled = false;
          } }, '建立虛擬範例'),
          h('button', { onclick: () => global.App.go('history') }, '📋 前往剪貼簿歷史'),
          h('button', { onclick: () => { global.App.go('sync'); setTimeout(() => global.Sync.simStart(), 300); } }, '📱 開啟虛擬 iPhone'),
          h('button', { onclick: async () => {
            if (!(await UI.confirm('清除虛擬範例的帳號、剪貼簿、裝置與紀錄？（真正的資料不會被刪）', '清除'))) return;
            try { const r = await P.api('demo_clear'); out.textContent = '已清除 ' + r.clips + ' 筆範例剪貼簿。'; } catch (e) { UI.toast(e.message, 'err'); }
          } }, '清除虛擬範例')),
        out);
    },

    async users() {
      const st = P.state || {};
      const list = h('div');
      this.card('使用者與權限', h('p', { class: 'hint' }, '單一公司、多位同事共用一台資料庫時，每個人的剪貼簿歷史、配對裝置、AI 紀錄各自分開；「公司共用素材」與共用範本大家都看得到。'),
        h('div', { class: 'acts' }, P.can('SYS', 2) ? h('button', { class: 'primary', onclick: () => this.editUser({ is_new: true, role: '一般使用者', perms: st.roles['一般使用者'], active: 1 }) }, '＋ 新增使用者') : null), list);
      const rows = await P.get('users');
      list.append(h('div', { class: 'table-wrap' }, h('table', { class: 'grid' }, h('tr', {}, ['帳號', '姓名', '角色', '部門', '狀態', '最近登入', ''].map((t) => h('th', {}, t))),
        rows.map((u) => h('tr', { class: u.demo ? 'demo' : '' }, h('td', {}, u.uid), h('td', {}, u.name + (u.demo ? '（範例）' : '')), h('td', {}, u.is_admin ? '系統管理員' : u.role), h('td', {}, u.dept),
          h('td', {}, u.active ? '啟用' : '停用'), h('td', {}, u.last_login), h('td', {}, P.can('SYS', 2) ? h('button', { class: 'small', onclick: () => this.editUser(u) }, '修改') : null))))));
    },
    editUser(u) {
      const st = P.state;
      const uid = h('input', { value: u.uid || '', placeholder: '帳號', disabled: !u.is_new });
      const name = h('input', { value: u.name || '', placeholder: '姓名' });
      const dept = h('input', { value: u.dept || '', placeholder: '部門' });
      const pw = h('input', { type: 'password', placeholder: u.is_new ? '密碼（至少 6 個字）' : '新密碼（不改請留白）' });
      const role = h('select', {}, Object.keys(st.roles).map((r) => h('option', { selected: r === (u.is_admin ? '系統管理員' : u.role) }, r)));
      const active = h('input', { type: 'checkbox', checked: u.active !== 0 });
      const perms = Object.assign({}, u.perms || st.roles[role.value]);
      const grid = h('table', { class: 'grid small' });
      const drawPerms = () => {
        grid.innerHTML = '';
        grid.append(h('tr', {}, h('th', {}, '功能'), ['無', '使用', '維護'].map((t) => h('th', {}, t))), st.funcs.map((f) => h('tr', { title: f.desc }, h('td', {}, f.name, h('div', { class: 'muted small' }, f.desc)),
          [0, 1, 2].map((l) => h('td', {}, h('input', { type: 'radio', name: 'p_' + f.id, checked: Number(perms[f.id] || 0) === l, onchange: () => { perms[f.id] = l; } }))))));
      };
      role.onchange = () => { Object.assign(perms, st.roles[role.value]); drawPerms(); };
      drawPerms();
      UI.dialog({ title: u.is_new ? '新增使用者' : '修改使用者', width: '640px', body: h('div', { class: 'form' }, uid, name, dept, pw, h('label', {}, '角色範本 ', role), h('label', { class: 'small' }, active, ' 啟用'), grid),
        buttons: [!u.is_new ? { text: '刪除', onclick: async () => { if (!(await UI.confirm('刪除帳號 ' + u.uid + '？', '刪除'))) return false; try { await P.api('user_delete', { uid: u.uid }); this.show('users'); } catch (e) { UI.toast(e.message, 'err'); return false; } } } : null,
          { text: '取消' }, { text: '儲存', cls: 'primary', onclick: async () => {
            try { await P.api('user_save', { uid: uid.value, name: name.value, dept: dept.value, pw: pw.value, role: role.value, is_admin: role.value === '系統管理員', active: active.checked ? 1 : 0, perms, is_new: !!u.is_new }); UI.toast('已儲存', 'ok'); this.show('users'); }
            catch (e) { UI.toast(e.message, 'err'); return false; }
          } }].filter(Boolean) });
    },

    async company() {
      if (!P.desktop) return this.localBackup();
      const c = await P.get('company');
      const name = h('input', { value: c.name, placeholder: '公司名稱' });
      this.card('公司設定', h('div', { class: 'form' }, h('label', {}, '公司名稱（範本的 {公司} 會帶入） ', name)),
        h('div', { class: 'acts' }, h('button', { class: 'primary', onclick: async () => { try { await P.api('company', { name: name.value, options: c.options }); P.state.company = { name: name.value }; UI.toast('已儲存', 'ok'); } catch (e) { UI.toast(e.message, 'err'); } } }, '儲存')));
      this.card('備份與還原', h('p', {}, '備份會把帳號、權限、剪貼簿歷史文字、分類、範本、配對裝置與紀錄存成一個 .sql.gz 檔，放在「文件\\資料助秘跨裝置同步剪貼簿」。圖片與檔案副本在資料夾 ' + c.data_dir + '\\clips，請一併備份。'),
        h('div', { class: 'acts' }, h('button', { class: 'primary', onclick: async () => { try { const r = await P.api('backup'); UI.toast('已備份：' + r.paths[0], 'ok'); } catch (e) { UI.toast(e.message, 'err'); } } }, '💾 立即備份'),
          h('button', { onclick: async () => {
            const paths = await P.pickFiles('backup', false);
            if (!paths || !paths[0]) return;
            if (!(await UI.confirm('還原會用備份檔的內容取代目前的資料，確定嗎？', '還原'))) return;
            try { await P.api('restore', { path: paths[0] }); UI.toast('還原完成，請重新登入', 'ok'); setTimeout(() => location.reload(), 1500); } catch (e) { UI.toast(e.message, 'err'); }
          } }, '♻ 從備份還原')));
    },

    localBackup() {
      this.card('備份與還原', h('p', {}, '備份會把剪貼簿歷史（含圖片）、分類、範本、配對群組與設定存成一個 .json 檔。換手機或清除瀏覽器資料前，請先備份。'),
        h('div', { class: 'acts' }, h('button', { class: 'primary', onclick: async () => { try { const r = await P.api('backup'); UI.toast('已備份：' + r.paths[0], 'ok'); } catch (e) { UI.toast(e.message, 'err'); } } }, '💾 立即備份'),
          h('button', { onclick: () => {
            const inp = h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } });
            inp.onchange = async () => {
              const f = inp.files[0]; inp.remove();
              if (!f || !(await UI.confirm('還原會用備份檔的內容取代目前的資料，確定嗎？', '還原'))) return;
              try { await P.api('restore', { file: f }); UI.toast('還原完成', 'ok'); setTimeout(() => location.reload(), 1200); } catch (e) { UI.toast(e.message, 'err'); }
            };
            document.body.append(inp); inp.click();
          } }, '♻ 從備份還原'),
          h('button', { onclick: async () => { if (await UI.confirm('清除這台裝置上的剪貼簿歷史？（釘選的會保留）', '清除')) { const r = await P.api('clip_clear'); UI.toast('已清除 ' + r.n + ' 筆', 'ok'); } } }, '🧹 清除歷史')));
    },

    async audit() {
      const rows = await P.get('audit');
      this.card('操作紀錄（最近 400 筆）', h('div', { class: 'table-wrap' }, h('table', { class: 'grid' }, h('tr', {}, ['時間', '帳號', '動作', '對象', '內容'].map((t) => h('th', {}, t))),
        rows.map((r) => h('tr', {}, h('td', {}, r.at), h('td', {}, r.uid), h('td', {}, r.action), h('td', {}, r.target), h('td', { class: 'small' }, (r.detail || '').slice(0, 120)))))));
    },
  };
  global.App.register('admin', Page);
})(window);
