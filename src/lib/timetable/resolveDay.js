// 1日の時間割を決める。順に当たったものを使う: 年間予定表 → 特曜日日程 → (臨時版・未実装) → 決定版。
const DAY_COL = { 1: '月', 2: '火', 3: '水', 4: '木', 5: '金' }; // getDay() の値 → 列の見出し
const GRADE_FLAG_COL = { 1: 2, 2: 3, 3: 4 }; // 年間予定表の C・D・E 列

// 「11/30」「2026/11/30」「2026-11-30」を、月/日の文字にそろえる
export const mdOf = (s) => String(s).split(/[/-]/).slice(-2).map((x) => +x).join('/');
const findRow = (rows, date) => (rows || []).find((r) => r[0] && mdOf(r[0]) === mdOf(date));
export const sameMd = (s, date) => mdOf(s) === `${date.getMonth() + 1}/${date.getDate()}`;
// 年間予定表の B 列の予定の文言(「通常」や空なら、空の文字)
export const annualHas = (annual, date) => !!findRow(annual, `${date.getMonth() + 1}/${date.getDate()}`); // 年間予定表に、その日の行があるか(土・日の表示に使う)
export const annualNoteOf = (annual, date) => { const t = findRow(annual, `${date.getMonth() + 1}/${date.getDate()}`)?.[1]; return t && t !== '通常' ? String(t) : ''; };
const nameOf = (v) => (typeof v === 'string' ? v : v?.name || '');

// date: Date。key: 「1-1」「2-A」など。base: 決定版の表(見出し＋1〜7限)。annual・special: 年間予定表・特曜日日程のタブ。
// templates: 時程テンプレート { 名前: { 限: { start, end } } }。戻り値: 1〜7限の { period, name, start, end, color }
export function resolveDay({ date, key, base, annual, special, templates, temporary = [] }) {
  if (!Array.isArray(base) || !base[0]) return []; // 表が読めていない・形が欠けているときは、落とさず空にする
  const wd = DAY_COL[date.getDay()];
  const md = `${date.getMonth() + 1}/${date.getDate()}`;
  const an = findRow(annual, md); // 土・日は、年間予定表に行があるときだけ出す
  if (!wd && !an) return [];
  const [grade] = String(key).split('-');
  const col = base[0].indexOf(wd);
  const tokuCol = base[0].indexOf('特');
  const cards = {};
  for (let p = 1; p <= 7; p++) cards[p] = { name: nameOf(base[p]?.[col]), color: null }; // 空の行は、Sheets が返さないことがある(行が足りない)

  // 臨時版(確定したもの): 授業の変更(periods)と、授業交換(swap)。特曜日と年間予定表より下
  temporary.forEach((e) => {
    const c = JSON.parse(e.json);
    if (sameMd(e.date, date)) (c.periods || []).forEach((x) => { cards[x.period] = { name: x.title, color: x.color || null }; });
    (c.swap || []).forEach(([a, b]) => {
      const mine = sameMd(a.date, date) ? a : sameMd(b.date, date) ? b : null;
      if (!mine) return;
      const other = mine === a ? b : a;
      const [m, d] = mdOf(other.date).split('/').map(Number);
      const od = new Date(date.getFullYear(), m - 1, d);
      const card = resolveDay({ date: od, key, base, annual, special, templates }).find((x) => x.period === other.period);
      cards[mine.period] = { name: card?.name || '', color: card?.color || null };
    });
  });

  // 特曜日: 午前は1〜3限を特1〜3、午後は4〜6限を特1〜3に置き換える(木曜は4・5限を特1・2)
  const sp = findRow(special, md);
  if (sp) {
    const map = sp[1] === '午前' ? { 1: 1, 2: 2, 3: 3 }
      : wd === '木' ? { 4: 1, 5: 2 } : { 4: 1, 5: 2, 6: 3 };
    Object.entries(map).forEach(([p, toku]) => { cards[p] = { name: nameOf(base[toku]?.[tokuCol]), color: null }; });
  }

  // 年間予定表: 時程のテンプレート(F列)と、変更内容(G列のJSON)。JSONは対象の学年だけに当てる
  const flagged = !!an && String(an[GRADE_FLAG_COL[grade]]).toLowerCase() === 'true';
  let tName = wd === '木' ? '木曜日' : '通常';
  if (an && an[5]) tName = an[5] === '考査' ? (flagged ? '考査_考査' : '考査_授業') : an[5];
  if (flagged && an?.[6]) {
    // タイトルが空の枠は、その限を出さない(時程テンプレートに時刻があっても)
    JSON.parse(an[6]).periods.forEach((c) => { cards[c.period] = c.title === '' ? { name: '', color: null, hidden: true } : { name: c.title, color: c.color }; });
  }

  const times = (templates || {})[tName] || {};
  const out = [];
  for (let p = 1; p <= 7; p++) {
    if (cards[p].hidden || (!times[p] && !cards[p].name)) continue; // 消した限や、7限がない表で授業もない行は出さない
    out.push({ period: p, name: cards[p].name, start: times[p]?.start || '', end: times[p]?.end || '', color: cards[p].color });
  }
  return out;
}

// 時程テンプレートのタブを読む。名前の行の下に「限・開始・終了」が続き、空の行で区切る
export function parseTemplates(rows) {
  const out = {};
  let cur = null;
  (rows || []).forEach((r) => {
    const a = String(r[0] ?? '').trim();
    if (!a) { cur = null; return; }
    if (/^\d+$/.test(a)) { if (cur) cur[+a] = { start: r[1] || '', end: r[2] || '' }; return; }
    cur = out[a] = {};
  });
  return out;
}
