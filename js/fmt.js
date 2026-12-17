/* 格式化小工具：檔案大小、路徑、種類圖示、多久以前 */
(function (global) {
  'use strict';
  const F = {};
  F.size = (n) => {
    n = Number(n || 0);
    if (n < 1024) return n + ' B';
    const u = ['KB', 'MB', 'GB', 'TB'];
    let i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
    return (n >= 100 ? n.toFixed(0) : n.toFixed(1)) + ' ' + u[i];
  };
  const BS = String.fromCharCode(92);
  const TRAIL = new RegExp('[' + BS + BS + '/]+$');
  const SEP = new RegExp('[' + BS + BS + '/]');
  F.base = (p) => String(p || '').replace(TRAIL, '').split(SEP).pop();
  F.dir = (p) => { const s = String(p || '').replace(TRAIL, ''); const i = Math.max(s.lastIndexOf(BS), s.lastIndexOf('/')); return i > 0 ? s.slice(0, i) : s; };
  F.join = (a, b) => (a ? a.replace(TRAIL, '') + BS + b : b);
  F.BS = BS;
  F.pct = (d, t) => (t ? Math.max(0, Math.min(100, Math.round((d * 100) / t))) : 0);
  F.dur = (sec) => { sec = Math.round(Number(sec || 0)); const hh = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60; return (hh ? hh + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0'); };
  F.speed = (bps) => (bps > 0 ? F.size(bps) + '/s' : '');
  F.KIND = { text: '📝', image: '🖼', file: '📎' };
  F.KIND_NAME = { text: '文字', image: '圖片', file: '檔案' };
  F.PLAT = { Windows: '🖥', Mac: '💻', iPhone: '📱', iPad: '📲', Android: '🤖', 線上版: '🌐', 虛擬: '🧪' };
  F.ago = (s) => {
    if (!s) return '';
    const t = new Date(String(s).replace(' ', 'T')).getTime();
    const d = (Date.now() - t) / 1000;
    if (d < 60) return '剛剛';
    if (d < 3600) return Math.floor(d / 60) + ' 分鐘前';
    if (d < 86400) return Math.floor(d / 3600) + ' 小時前';
    if (d < 86400 * 7) return Math.floor(d / 86400) + ' 天前';
    return String(s).slice(0, 10);
  };
  global.F = F;
})(window);
