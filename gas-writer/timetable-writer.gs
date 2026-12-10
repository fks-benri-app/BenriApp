// 書き込み専用の GAS(ボットのアカウントの持ち物)。学校のアカウントの GAS からだけ呼ばれ、合言葉が合うときだけ書く。
// 別のプロジェクトに置き、「次のユーザーとして実行: 自分」「アクセスできるユーザー: 全員」で公開する。
// スクリプトプロパティ: TIMETABLE_SHEET_ID(ボットのシートの ID)、WRITER_SECRET(合言葉。学校の GAS と同じ値)。
const WRITE_MAX_CANDIDATES_ = 3;
const BASE_DATE_ = 'base';
const OPS_ = { vote: voteWrite_, propose: proposeWrite_, initBase: initBaseWrite_, read: readWrite_, readMany: readManyWrite_ };
const READ_TABS_ = ['決定版', '提案版', '臨時版', '特曜日日程', '年間予定表', '時程テンプレート'];

function doPost(e) {
  let res;
  let lock = null;
  let isWrite = false;
  try {
    const body = JSON.parse(e.postData.contents);
    const expected = PropertiesService.getScriptProperties().getProperty('WRITER_SECRET');
    if (!expected || body.secret !== expected) throw new Error('許可されていません');
    const op = OPS_[body.op];
    if (!op) throw new Error('操作が違います');
    if (body.op === 'read' || body.op === 'readMany') {
      res = body.args && body.args.fresh ? op(body.args) : cachedRead_(body.op, body.args, op); // fresh: 保持を通さず読む
    } else {
      // 書き込みだけ直列化する。同時投票で追記・集計・書き戻しが競合しないため
      isWrite = true;
      lock = LockService.getScriptLock();
      lock.waitLock(10000);
      res = op(body.args);
    }
  } catch (err) {
    res = { error: String(err.message || err) };
  } finally {
    if (lock) lock.releaseLock();
    if (isWrite) bumpVer_(); // 書けたかどうかに関わらず、読み取りの覚えを無効にする
  }
  return ContentService.createTextOutput(JSON.stringify(res)).setMimeType(ContentService.MimeType.JSON);
}

// 読み取りの覚え(5分)。版番号を進めると、古い覚えは使われない。版は、この GAS の書き込みと、シートの直接の編集(onSheetChange_)で進む
const VER_KEY_ = 'tt:ver';
const READ_CACHE_SEC_ = 60;

function bumpVer_() {
  CacheService.getScriptCache().put(VER_KEY_, String(Date.now()), READ_CACHE_SEC_);
}

function cachedRead_(op, args, fn) {
  const cache = CacheService.getScriptCache();
  const ver = cache.get(VER_KEY_) || '0';
  const id = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, op + JSON.stringify(args)));
  const key = 'tt:' + ver + ':' + id; // 鍵は250字まで
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const res = fn(args);
  const text = JSON.stringify(res);
  if (text.length < 95000) cache.put(key, text, READ_CACHE_SEC_); // 1つの値は100KBまで
  return res;
}

// シートが編集されたら(トリガー)版を進める。ボットのアカウントで、installSheetChangeTrigger を1回実行して付ける
function onSheetChange_() {
  bumpVer_();
}

function installSheetChangeTrigger() {
  ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === 'onSheetChange_').forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onSheetChange_').forSpreadsheet(ssOf_()).onChange().create();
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

// openById は高いので、1回の実行では1回だけ開く
let ssCache_ = null;
const sheetCache_ = {};

function ssOf_() {
  if (!ssCache_) ssCache_ = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('TIMETABLE_SHEET_ID'));
  return ssCache_;
}

function sheetOf_(name) {
  if (!(name in sheetCache_)) sheetCache_[name] = ssOf_().getSheetByName(name);
  return sheetCache_[name];
}

function logSheet_() {
  return sheetOf_('記録') || (sheetCache_['記録'] = ssOf_().insertSheet('記録'));
}

// appendRow は末尾探索が遅いので、最終行の次へまとめて書く
function appendRow_(sheet, row) {
  sheet.getRange(sheet.getLastRow() + 1, 1, 1, row.length).setValues([row]);
}

// 記録の B:F(誰・日付・鍵・案・種類)だけを値で読む。表示文字列化と全列読みを避ける
function logRows_() {
  const log = sheetOf_('記録');
  if (!log || log.getLastRow() < 2) return [];
  return log.getRange(2, 2, log.getLastRow() - 1, 5).getValues();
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

// 投票を記録し、件数を数える。確定は、件数が threshold 以上の案(最も多い案。同数なら先の行)
function voteWrite_(a) {
  const candidate = canon_(a.candidate);
  if (!candidate) throw new Error('案の形が違います');
  const rows = logRows_(); // 追記前に1回だけ読む。自分の票は下でメモリに足す
  appendRow_(logSheet_(), [new Date().toISOString(), a.me, a.date, a.key, candidate, '投票']);
  rows.push([a.me, a.date, a.key, candidate, '投票']);

  // 同じ人は、最新の1票だけを数える
  const latest = {};
  rows.forEach((r) => {
    if (dateKey_(r[1]) === a.date && r[2] === a.key && r[3] && (r[4] || '投票') === '投票') latest[r[0]] = canon_(r[3]);
  });
  const counts = {};
  Object.keys(latest).forEach((id) => { counts[latest[id]] = (counts[latest[id]] || 0) + 1; });

  if (a.date === BASE_DATE_) return voteBase_(a, candidate, counts, rows);

  // 授業変更の案(臨時版)。件数を書き、確定を付ける
  const temp = sheetOf_('臨時版');
  const tempRows = temp.getLastRow() < 2 ? [] : temp.getRange(2, 1, temp.getLastRow() - 1, 5).getValues();
  const mine = (r) => dateKey_(r[0]) === a.date && r[1] === a.key && r[2];
  let winner = null;
  let winnerVotes = 0;
  tempRows.forEach((r) => {
    if (!mine(r)) return;
    const c = canon_(r[2]);
    const n = counts[c] || 0;
    if (n >= a.threshold && n > winnerVotes) { winner = c; winnerVotes = n; }
  });
  // D:件数、E:確定 を、対象行を含む区間だけ1回の setValues で書く(他行は読んだ値をそのまま戻す)
  const targets = [];
  tempRows.forEach((r, i) => { if (mine(r)) targets.push(i); });
  if (targets.length) {
    const first = targets[0];
    const last = targets[targets.length - 1];
    const out = tempRows.slice(first, last + 1).map((r) => [r[3], r[4]]);
    targets.forEach((i) => {
      const c = canon_(tempRows[i][2]);
      out[i - first] = [counts[c] || 0, c === winner];
    });
    temp.getRange(first + 2, 4, out.length, 2).setValues(out);
  }
  return { counts, total: a.total, threshold: a.threshold, confirmed: winner };
}

// 提案版の投票。最新の提案に、閾値以上の票が入ったら、決定版へ上書きする(1回だけ)
function voteBase_(a, candidate, counts, rows) {
  let cur = null;  // いま提案版にある案
  let done = null; // 決定版に入れた案
  rows.forEach((r) => {
    if (dateKey_(r[1]) !== BASE_DATE_ || r[2] !== a.key || !r[3]) return;
    if (r[4] === '案') cur = canon_(r[3]);
    if (r[4] === '確定') done = canon_(r[3]);
  });
  const n = counts[candidate] || 0;
  if (n >= a.threshold && candidate === cur && candidate !== done) {
    if (!a.range || !rangeOk_(a.range) || !blockOk_(a.block)) throw new Error('表の形が違います');
    if (canon_(JSON.stringify(a.block)) !== candidate) throw new Error('案と表が違います');
    bodyRange_(sheetOf_('決定版'), a.range).setValues(a.block.slice(1).map((r) => r.slice(1).map((c) => String(c ?? ''))));
    appendRow_(logSheet_(), [new Date().toISOString(), a.me, BASE_DATE_, a.key, candidate, '確定']);
    return { counts, total: a.total, threshold: a.threshold, confirmed: candidate, applied: true };
  }
  return { counts, total: a.total, threshold: a.threshold, confirmed: done === candidate ? candidate : null, applied: false };
}

// 修正の案(提案版: 決定版と同じ表の形を、クラスごとに1つ置く)
// 1人が1日に出せる案は2回まで(日本時間の日付で数える)
const PROPOSE_PER_DAY_ = 2;
function proposalsToday_(me) {
  const sheet = logSheet_();
  if (sheet.getLastRow() < 2) return 0;
  const today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, 6).getValues()
    .filter((r) => r[1] === me && r[5] === '案' && Utilities.formatDate(new Date(r[0]), 'Asia/Tokyo', 'yyyy-MM-dd') === today).length;
}

function proposeWrite_(a) {
  if (proposalsToday_(a.me) >= PROPOSE_PER_DAY_) throw new Error('1日に出せる案は2回までです');
  if (a.date === 'base') {
    if (!rangeOk_(a.range) || !blockOk_(a.block)) throw new Error('表の形が違います');
    bodyRange_(sheetOf_('提案版'), a.range).setValues(a.block.slice(1).map((r) => r.slice(1).map((c) => String(c ?? ''))));
    logProposal_(a);
    logVote_(a); // 出した本人の1票
    return { added: true };
  }
  // 授業変更の案(臨時版、1つの変更につき最大3つ)。同じ案は1つにまとめる
  const sheet = sheetOf_('臨時版');
  const all = sheet.getLastRow() < 2 ? [] : sheet.getRange(2, 1, sheet.getLastRow() - 1, 3).getValues();
  const rows = all.filter((r) => dateKey_(r[0]) === a.date && r[1] === a.key);
  if (rows.some((r) => r[2] && canon_(r[2]) === a.candidate)) return { added: false };
  if (rows.length >= WRITE_MAX_CANDIDATES_) throw new Error('この変更の案は3つまでです');
  appendRow_(sheet, [a.date, a.key, a.candidate, 1, false, String(a.name || '').slice(0, 60)]); // D: 件数(出した本人の1票を最初から数える)、E: 確定、F: 出した人の名前
  logProposal_(a);
  logVote_(a); // 出した本人の1票
  return { added: true };
}

// 修正・交換の案を、記録に1行足す(誰が、いつ、何を出したか)。投票と同じ列で、種類だけ「案」
function logProposal_(a) {
  appendRow_(logSheet_(), [new Date().toISOString(), a.me, a.date, a.key, a.candidate, '案']);
}

// 出した本人の1票を、投票と同じ記録に入れる(同じ人の最新の1票だけを数えるので、あとで投票しても二重にならない)
function logVote_(a) {
  appendRow_(logSheet_(), [new Date().toISOString(), a.me, a.date, a.key, canon_(a.candidate), '投票']);
}

// 時間割の表を読んで返す(生徒の権限では開けないので、この GAS が読む)。タブ名と範囲は、許可したものだけ
function readWrite_(a) {
  if (READ_TABS_.indexOf(a.tab) < 0) throw new Error('タブの名前が違います');
  if (a.range && !rangeOk_(a.range)) throw new Error('範囲の形式が違います');
  const sheet = sheetOf_(a.tab);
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
  const body = bodyRange_(sheetOf_('決定版'), a.range);
  if (body.getDisplayValues().some((r) => r.some((c) => c !== ''))) throw new Error('この表には既に授業予定表があります');
  body.setValues(a.block.slice(1).map((r) => r.slice(1).map((c) => String(c ?? ''))));
  return { written: true };
}

// 表の中身(1〜7限・月〜特)だけの範囲。見出しと限の列は、シートのものを残す
function bodyRange_(sheet, range) {
  const r = sheet.getRange(range);
  return sheet.getRange(r.getRow() + 1, r.getColumn() + 1, r.getNumRows() - 1, r.getNumColumns() - 1);
}
