/* AI 助秘：各動作的提示詞（電腦版交給程式核心呼叫 Claude 或本機 Ollama；線上版直接呼叫，金鑰存在這台裝置）。
 * 另有「免費小工具」（簡繁轉換、全半形、去空白、字數…）不用 AI、不用網路。 */
(function (global) {
  'use strict';
  const P = global.Platform;
  const BASE = '你是「資料助秘」的 AI 助秘，協助文書、影音剪輯與圖像編輯工作者整理剪貼簿裡的素材。' +
    '一律用繁體中文（台灣用語）回答，除非動作要求其他語言。直接給結果，不要開場白、不要解釋你做了什麼。';
  const A = {};
  A.ACTIONS = [
    { id: 'summary', icon: '📌', name: '摘要', desc: '三到五句話', prompt: '請把下面的內容摘要成三到五句話，保留關鍵數字、人名、日期。' },
    { id: 'bullets', icon: '📋', name: '條列重點', desc: '整理成清單', prompt: '請把下面的內容整理成條列重點（每點一行，以「• 」開頭，最多 10 點）。' },
    { id: 'polish', icon: '✨', name: '潤飾', desc: '通順、專業', prompt: '請潤飾下面的文字，讓它更通順、專業，意思不變，長度相近。' },
    { id: 'formal', icon: '🏛', name: '公文語氣', desc: '改成正式用語', prompt: '請把下面的內容改寫成台灣公司或機關常用的正式公文語氣（主旨、說明的寫法），用詞精簡。' },
    { id: 'fix', icon: '🩹', name: '修錯字', desc: '錯字與標點', prompt: '請修正下面文字的錯字、贅字與標點符號（使用全形中文標點），其他內容保持原樣。只輸出修正後的全文。' },
    { id: 'en', icon: '🇺🇸', name: '翻成英文', desc: 'English', prompt: '請把下面的內容翻譯成自然流暢的英文。只輸出譯文。' },
    { id: 'zh', icon: '🇹🇼', name: '翻成中文', desc: '繁體中文', prompt: '請把下面的內容翻譯成繁體中文（台灣用語）。只輸出譯文。' },
    { id: 'ja', icon: '🇯🇵', name: '翻成日文', desc: '日本語', prompt: '請把下面的內容翻譯成自然的日文。只輸出譯文。' },
    { id: 'expand', icon: '🌱', name: '擴寫', desc: '寫得更完整', prompt: '請根據下面的內容擴寫成一段完整的文章（約原本的兩到三倍長），保持原意。' },
    { id: 'title', icon: '🏷', name: '下標題', desc: '五個標題建議', prompt: '請為下面的內容想 5 個吸引人的標題（每行一個，不要編號以外的說明）。' },
    { id: 'merge', icon: '🧩', name: '創意彙整', desc: '多段素材→企劃', multi: true, prompt: '下面是使用者從不同地方複製的多段素材。請彙整成一份企劃大綱：一、主題與目標；二、重點內容（條列）；三、可以發展的創意點子 3 個；四、下一步待辦。' },
    { id: 'script', icon: '🎬', name: '影片腳本', desc: '分鏡與旁白', multi: true, prompt: '請把下面的素材改寫成短影片腳本（60～90 秒）：以表格列出「時間、畫面、旁白、字幕」，最後附上建議的背景音樂風格。' },
    { id: 'post', icon: '📣', name: '社群貼文', desc: 'FB／IG 貼文', prompt: '請根據下面的內容寫一則臉書／IG 貼文：吸睛開頭、三到五行重點、結尾行動呼籲，加上 3～5 個 #主題標籤，可適度使用表情符號。' },
    { id: 'image', icon: '🖼', name: '看圖說明', desc: '圖片內容與文字', image: true, prompt: '請說明這張圖片的內容；如果圖片裡有文字，請先完整列出圖片中的文字（保持原本的段落），再用兩三句話說明這張圖的重點與可以怎麼使用（例如當作簡報、影片縮圖、文件插圖）。' },
    { id: 'ask', icon: '💬', name: '自由提問', desc: '自己下指令', prompt: '' },
  ];

  /** 執行：texts＝選取的文字素材；images＝圖片歷史的編號；ask＝自由提問的指令 */
  A.run = async function (id, o) {
    const act = A.ACTIONS.find((x) => x.id === id) || A.ACTIONS[A.ACTIONS.length - 1];
    const texts = (o.texts || []).filter((t) => String(t || '').trim());
    if (!texts.length && !(o.images || []).length) throw new Error('請先選擇或貼上要處理的內容');
    const instr = act.id === 'ask' ? (o.ask || '').trim() : act.prompt;
    if (!instr) throw new Error('請輸入要 AI 助秘做什麼');
    const material = texts.length > 1 ? texts.map((t, i) => '【素材 ' + (i + 1) + '】\n' + t).join('\n\n') : (texts[0] || '');
    const content = instr + (material ? '\n\n----- 內容 -----\n' + material : '');
    const req = { system: BASE, messages: [{ role: 'user', content }], effort: 'low', max_tokens: 4000 };
    return P.api('ai_run', { action: act.name, req, images: o.images || [], provider: o.provider || '' });
  };

  // ---------------------------------------------------------------- 免費小工具（不用 AI）
  const FW = (s) => s.replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xFEE0)).replace(/ /g, '　');
  const HW = (s) => s.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/　/g, ' ');
  A.TOOLS = [
    { id: 's2t', name: '簡→繁', run: (t) => P.api('text_convert', { mode: 's2t', text: t }).then((r) => r.text) },
    { id: 't2s', name: '繁→簡', run: (t) => P.api('text_convert', { mode: 't2s', text: t }).then((r) => r.text) },
    { id: 'trim', name: '去多餘空白', run: (t) => t.split('\n').map((l) => l.replace(/[ \t　]+/g, ' ').trim()).filter((l, i, a) => l || (a[i - 1] && a[i - 1].trim())).join('\n') },
    { id: 'oneline', name: '合併成一行', run: (t) => t.replace(/\s*\n\s*/g, ' ').trim() },
    { id: 'hw', name: '全形→半形', run: HW },
    { id: 'fw', name: '半形→全形', run: FW },
    { id: 'upper', name: '英文大寫', run: (t) => t.toUpperCase() },
    { id: 'lower', name: '英文小寫', run: (t) => t.toLowerCase() },
    { id: 'number', name: '每行加編號', run: (t) => t.split('\n').filter((l) => l.trim()).map((l, i) => (i + 1) + '. ' + l.trim()).join('\n') },
    { id: 'count', name: '字數統計', info: true, run: (t) => {
      const zh = (t.match(/[一-鿿]/g) || []).length, en = (t.match(/[A-Za-z]+/g) || []).length;
      return '總字元 ' + t.length + '｜中文字 ' + zh + '｜英文單字 ' + en + '｜行數 ' + t.split('\n').length;
    } },
  ];
  global.AI = A;
})(window);
