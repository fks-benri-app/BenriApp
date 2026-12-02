// 時間割のシートを読んで返す。タブ(シート)は許可した名前だけ。範囲を指定しなければ、タブ全体。
const TIMETABLE_TABS_ = ['決定版', '提案版', '臨時版', '特曜日日程', '年間予定表', '時程テンプレート'];

function timetableResponse_(p) {
  let res;
  try {
    requireStudent_(p);
    res = readTimetableSheet_(p.sheet || '決定版', p.range || '');
  } catch (e) {
    res = { error: String(e.message || e) };
  }
  return jsonpOut_(p.callback, res);
}

function readTimetableSheet_(tab, range) {
  if (TIMETABLE_TABS_.indexOf(tab) < 0) throw new Error('タブの名前が違います');
  if (range && !/^[A-Z]{1,2}\d{1,4}:[A-Z]{1,2}\d{1,4}$/.test(range)) throw new Error('範囲の形式が違います');
  return writerCall_('read', { tab, range }).values; // シートは書き込み用の GAS(ボットの持ち物)が読む
}

// 複数のタブ・範囲を、1回で読んで返す(reads は [{tab, range}] の JSON 文字列)
function timetableManyResponse_(p) {
  let res;
  try {
    requireStudent_(p);
    const reads = JSON.parse(p.reads || '[]');
    if (!Array.isArray(reads)) throw new Error('読む指定の形が違います');
    reads.forEach((r) => {
      if (TIMETABLE_TABS_.indexOf(r.tab) < 0) throw new Error('タブの名前が違います');
      if (r.range && !/^[A-Z]{1,2}\d{1,4}:[A-Z]{1,2}\d{1,4}$/.test(r.range)) throw new Error('範囲の形式が違います');
    });
    res = writerCall_('readMany', { reads }).values;
  } catch (e) {
    res = { error: String(e.message || e) };
  }
  return jsonpOut_(p.callback, res);
}

// 授業表の位置。src/data/timetableLayout.json と同じ値(変えたら両方直す)
const TABLE_LAYOUT_ = { startRow: 1, blockRows: 8, blockGap: 1, left: { 1: 'A', 2: 'I', 3: 'Q' }, letters: { 1: ['1', '2', '3', '4', '5', '6', '7'], 2: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], 3: ['A', 'B', 'C', 'K', 'L', 'M', 'N', 'O'] } };

// 鍵(例 2-A)から、決定版の表の範囲(例 I1:O8)を計算する
function blockRangeOfKey_(key) {
  const [g, letter] = String(key).split('-');
  const i = (TABLE_LAYOUT_.letters[g] || []).indexOf(letter);
  if (i < 0) throw new Error('この授業の表が見つかりません');
  const top = TABLE_LAYOUT_.startRow + i * (TABLE_LAYOUT_.blockRows + TABLE_LAYOUT_.blockGap);
  const left = TABLE_LAYOUT_.left[g];
  const right = String.fromCharCode(left.charCodeAt(0) + 6); // 見出しを含めて7列
  return left + top + ':' + right + (top + TABLE_LAYOUT_.blockRows - 1);
}

// 決定版の、自分の講座の空の表に、初めて書き込む。空でなければ書かない
function initBaseResponse_(p) {
  let res;
  try {
    res = initBase_(p);
  } catch (e) {
    res = { error: String(e.message || e) };
  }
  return jsonpOut_(p.callback, res);
}

function initBase_(p) {
  const key = p.key;
  const { me } = voterOf_(p); // 本人確認(ID トークンと Google セッション)
  assertOwnGrade_(me, key); // 自分の学年の表だけ(講座は本人の申告なので、学年だけ照らす)
  const block = JSON.parse(p.candidate);
  if (!Array.isArray(block) || block.length !== 8 || block.some((r) => !Array.isArray(r) || r.length !== 7)) throw new Error('表の形が違います');
  return writerCall_('initBase', { range: blockRangeOfKey_(key), block }); // 空かどうかは書き込み専用の GAS が確かめる
}
