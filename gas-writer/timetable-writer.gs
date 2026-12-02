// 書き込み専用の GAS(ボットのアカウントの持ち物)。学校のアカウントの GAS からだけ呼ばれ、合言葉が合うときだけ書く。
// 別のプロジェクトに置き、「次のユーザーとして実行: 自分」「アクセスできるユーザー: 全員」で公開する。
// スクリプトプロパティ: TIMETABLE_SHEET_ID(ボットのシートの ID)、WRITER_SECRET(合言葉。学校の GAS と同じ値)。
const WRITE_MAX_CANDIDATES_ = 3;
const BASE_DATE_ = 'base';
const OPS_ = { vote: voteWrite_, propose: proposeWrite_, initBase: initBaseWrite_, read: readWrite_, readMany: readManyWrite_ };
const READ_TABS_ = ['決定版', '提案版', '臨時版', '特曜日日程', '年間予定表', '時程テンプレート'];

function doPost(e) {
  let res;
  try {
    const body = JSON.parse(e.postData.contents);
    const expected = PropertiesService.getScriptProperties().getProperty('WRITER_SECRET');
    if (!expected || body.secret !== expected) throw new Error('許可されていません');
    const op = OPS_[body.op];
    if (!op) throw new Error('操作が違います');
    // 書き込み系は直列化する。同時実行で「確認してから書く」処理が競合し、
    // 案の上限超過・二重書き込み・集計の上書きが起きるのを防ぐ
    if (body.op === 'read' || body.op === 'readMany') {
      res = op(body.args);
    } else {
      const lock = LockService.getScriptLock();
      if (!lock.tryLock(30000)) throw new Error('混み合っています。少し待ってからもう一度試してください');
      try { res = op(body.args); } finally { lock.releaseLock(); }
    }
  } catch (err) {
    res = { error: String(err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(res)).setMimeType(ContentService.MimeType.JSON);
}


// セルの文字列が数式として解釈されないようにする(先頭が = + - @ のものは文字として書く)
function cell_(v) {
  const s = String(v ?? '');
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

// 範囲(例 I1:O8)と、表(8行×7列)の形を確かめる。書き込み先を広げないため
function rangeOk_(range) {
  return /^[A-Z]{1,2}\d{1,4}:[A-Z]{1,2}\d{1,4}$/.test(range);
}

function blockOk_(block) {
  return Array.isArray(block) && block.length === 8 && block.every((r) => Array.isArray(r) && r.length === 7);
}

// 公開の確認用。ブラウザで開いて ok が出れば、公開設定と設定値の有無が正しい(合言葉の中身は出さない)
function doGet() {
  const props = PropertiesService.getScriptProperties();
  return ContentService.createTextOutput(JSON.stringify({ ok: true, sheetSet: Boolean(props.getProperty('TIMETABLE_SHEET_ID')), secretSet: Boolean(props.getProperty('WRITER_SECRET')) })).setMimeType(ContentService.MimeType.JSON);
}

function ssOf_() {
  return SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('TIMETABLE_SHEET_ID'));
}

// 日付の見た目を、「M/D」か「base」に直す。シートは「12/3」を日付として保存することがあり、そのまま比べると一致しなくなる
function dateKey_(v) {
  if (v === 'base') return 'base';
  if (v instanceof Date) return (v.getMonth() + 1) + '/' + v.getDate();
  const m = String(v || '').match(/(\d{1,2})[\/-](\d{1,2})\s*$/);
  return m ? Number(m[1]) + '/' + Number(m[2]) : String(v || '');
}

// 候補の JSON を、比べられる形にそろえる
function canon_(s) {
  try { return JSON.stringify(JSON.parse(s)); } catch (e) { return ''; }
}

// シートを、見た目どおりの文字で読む(日付の変換の影響を受けない)
function displayRows_(sheet) {
  return sheet ? sheet.getDataRange().getDisplayValues() : [];
}

// 投票を記録し、件数を数える。確定は、件数が threshold 以上の案(最も多い案。同数なら先の行)
function voteWrite_(a) {
  const ss = ssOf_();
  const log = ss.getSheetByName('記録') || ss.insertSheet('記録');
  const candidate = canon_(a.candidate);
  if (!candidate) throw new Error('案の形が違います');
  log.appendRow([new Date().toISOString(), a.me, cell_(a.date), cell_(a.key), candidate, '投票']);

  // 同じ人は、最新の1票だけを数える
  const latest = {};
  displayRows_(log).slice(1).forEach((r) => {
    if (dateKey_(r[2]) === a.date && r[3] === a.key && r[4] && (r[5] || '投票') === '投票') latest[r[1]] = canon_(r[4]);
  });
  const counts = {};
  Object.keys(latest).forEach((id) => { counts[latest[id]] = (counts[latest[id]] || 0) + 1; });

  if (a.date === BASE_DATE_) return voteBase_(ss, a, candidate, counts);

  // 授業変更の案(臨時版)。件数を書き、確定を付ける
  const temp = ss.getSheetByName('臨時版');
  const rows = displayRows_(temp);
  const mine = (r, i) => i > 0 && dateKey_(r[0]) === a.date && r[1] === a.key && r[2];
  let winner = null;
  let winnerCount = 0;
  rows.forEach((r, i) => {
    if (!mine(r, i)) return;
    const c = canon_(r[2]);
    const n = counts[c] || 0;
    // 確定は、件数が threshold 以上の案のうち最も多い案。同数なら先の行を残す
    if (n >= a.threshold && n > winnerCount) { winner = c; winnerCount = n; }
  });
  rows.forEach((r, i) => {
    if (!mine(r, i)) return;
    const c = canon_(r[2]);
    temp.getRange(i + 1, 4, 1, 2).setValues([[counts[c] || 0, c === winner]]); // D: 件数、E: 確定
  });
  return { counts, total: a.total, threshold: a.threshold, confirmed: winner };
}

// 提案版の投票。最新の提案に、閾値以上の票が入ったら、決定版へ上書きする(1回だけ)
function voteBase_(ss, a, candidate, counts) {
  const cur = latestOf_(ss, a.key, '案');   // いま提案版にある案
  const done = latestOf_(ss, a.key, '確定'); // 決定版に入れた案
  const n = counts[candidate] || 0;
  if (n >= a.threshold && candidate === cur && candidate !== done) {
    if (!a.range || !rangeOk_(a.range) || !blockOk_(a.block)) throw new Error('表の形が違います');
    if (canon_(JSON.stringify(a.block)) !== candidate) throw new Error('案と表が違います');
    bodyRange_(ss.getSheetByName('決定版'), a.range).setValues(a.block.slice(1).map((r) => r.slice(1).map((c) => cell_(c))));
    const log = ss.getSheetByName('記録') || ss.insertSheet('記録');
    log.appendRow([new Date().toISOString(), a.me, BASE_DATE_, cell_(a.key), candidate, '確定']);
    return { counts, total: a.total, threshold: a.threshold, confirmed: candidate, applied: true };
  }
  return { counts, total: a.total, threshold: a.threshold, confirmed: done === candidate ? candidate : null, applied: false };
}

// 記録から、提案版(base)の、その種類(案・確定)の最新の案を取る。無ければ null
function latestOf_(ss, key, kind) {
  const log = ss.getSheetByName('記録');
  if (!log) return null;
  let found = null;
  displayRows_(log).slice(1).forEach((r) => {
    if (dateKey_(r[2]) === BASE_DATE_ && r[3] === key && r[5] === kind && r[4]) found = canon_(r[4]);
  });
  return found;
}

// 修正の案(提案版: 決定版と同じ表の形を、クラスごとに1つ置く)
function proposeWrite_(a) {
  if (a.date === 'base') {
    if (!rangeOk_(a.range) || !blockOk_(a.block)) throw new Error('表の形が違います');
    bodyRange_(ssOf_().getSheetByName('提案版'), a.range).setValues(a.block.slice(1).map((r) => r.slice(1).map((c) => cell_(c))));
    logProposal_(a);
    return { added: true };
  }
  // 授業変更の案(臨時版、1つの変更につき最大3つ)。同じ案は1つにまとめる
  const sheet = ssOf_().getSheetByName('臨時版');
  const rows = sheet.getDataRange().getValues().slice(1).filter((r) => r[0] === a.date && r[1] === a.key);
  if (rows.some((r) => r[2] && JSON.stringify(JSON.parse(r[2])) === a.candidate)) return { added: false };
  if (rows.length >= WRITE_MAX_CANDIDATES_) throw new Error('この変更の案は3つまでです');
  sheet.appendRow([cell_(a.date), cell_(a.key), a.candidate, 0, false]); // D: 件数、E: 確定
  logProposal_(a);
  return { added: true };
}

// 修正・交換の案を、記録に1行足す(誰が、いつ、何を出したか)。投票と同じ列で、種類だけ「案」
function logProposal_(a) {
  const ss = ssOf_();
  const log = ss.getSheetByName('記録') || ss.insertSheet('記録');
  log.appendRow([new Date().toISOString(), a.me, cell_(a.date), cell_(a.key), a.candidate, '案']);
}

// 時間割の表を読んで返す(生徒の権限では開けないので、この GAS が読む)。タブ名と範囲は、許可したものだけ
function readWrite_(a) {
  if (READ_TABS_.indexOf(a.tab) < 0) throw new Error('タブの名前が違います');
  if (a.range && !rangeOk_(a.range)) throw new Error('範囲の形式が違います');
  const sheet = ssOf_().getSheetByName(a.tab);
  if (!sheet) throw new Error('タブが見つかりません: ' + a.tab);
  return { values: (a.range ? sheet.getRange(a.range) : sheet.getDataRange()).getDisplayValues() };
}

// 複数のタブ・範囲を、1回の呼び出しで読む(読み込みの往復を減らす)
function readManyWrite_(a) {
  if (!Array.isArray(a.reads) || a.reads.length > 10) throw new Error('読む数が違います');
  return { values: a.reads.map((r) => readWrite_(r).values) };
}

// 決定版の空の表に、初めて書く。埋まっていれば書かない
function initBaseWrite_(a) {
  if (!rangeOk_(a.range) || !blockOk_(a.block)) throw new Error('表の形が違います');
  const body = bodyRange_(ssOf_().getSheetByName('決定版'), a.range);
  if (body.getDisplayValues().some((r) => r.some((c) => c !== ''))) throw new Error('この表には既に授業予定表があります');
  body.setValues(a.block.slice(1).map((r) => r.slice(1).map((c) => cell_(c))));
  return { written: true };
}

// 表の中身(1〜7限・月〜特)だけの範囲。見出しと限の列は、シートのものを残す
function bodyRange_(sheet, range) {
  const r = sheet.getRange(range);
  return sheet.getRange(r.getRow() + 1, r.getColumn() + 1, r.getNumRows() - 1, r.getNumColumns() - 1);
}
