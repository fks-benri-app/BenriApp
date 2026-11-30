// 臨時版の投票: 生徒が案を選ぶ。記録に残し、登録者の25%(切り上げ)がそろったら、その案を確定する。
const VOTE_RATIO_ = 0.25;

function voteResponse_(p) {
  let res;
  try {
    res = castTimetableVote_(p);
  } catch (e) {
    res = { error: String(e.message || e) };
  }
  return jsonpOut_(p.callback, res);
}

// 提案版の行は、日付の代わりにこの値を入れる
const BASE_DATE_ = 'base';

// 送り主(学校のアカウント)と、その人の表の鍵・講座・学年。鍵が違えば投票も案出しもできない
function voterOf_(wantedKey) {
  // appscript.json: 実行は利用者・ドメイン内のみ
  const info = parseStudentId_(Session.getActiveUser().getEmail());
  if (!info) throw new Error('学校のアカウントではありません');
  const me = info.studentId;
  const grade = gradeOfId_(me);
  const user = fsGetDoc_('users/' + me);
  const letter = user && user.fields && user.fields.courseLetter ? user.fields.courseLetter.stringValue : '';
  const key = grade === 1 ? '1-' + Number(me.slice(2, 4)) : grade ? grade + '-' + letter : '';
  if (!key || key !== wantedKey) throw new Error('この表には投票できません');
  return { me, grade, letter, key };
}

function castTimetableVote_(p) {
  const { me, grade, letter, key } = voterOf_(p.key);
  const candidate = JSON.stringify(JSON.parse(p.candidate)); // 形をそろえて比べる

  const ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('TIMETABLE_SHEET_ID'));
  const log = ss.getSheetByName('記録') || ss.insertSheet('記録');
  log.appendRow([new Date().toISOString(), me, p.date, key, candidate]);

  // 同じ人は、最新の1票だけを数える
  const latest = {};
  log.getDataRange().getValues().forEach((r) => {
    if (r[2] === p.date && r[3] === key) latest[r[1]] = JSON.stringify(JSON.parse(r[4]));
  });
  const counts = {};
  Object.keys(latest).forEach((id) => { counts[latest[id]] = (counts[latest[id]] || 0) + 1; });

  const total = countRegistrants_(letter, grade);
  const threshold = Math.ceil(total * VOTE_RATIO_);
  const temp = ss.getSheetByName(p.date === BASE_DATE_ ? '提案版' : '臨時版');
  const rows = temp.getDataRange().getValues();
  let winner = null;
  rows.forEach((r, i) => {
    if (i === 0 || r[0] !== p.date || r[1] !== key) return;
    const c = JSON.stringify(JSON.parse(r[2]));
    if ((counts[c] || 0) >= threshold && (counts[c] || 0) > 0) winner = c;
  });
  rows.forEach((r, i) => {
    if (i === 0 || r[0] !== p.date || r[1] !== key) return;
    const c = JSON.stringify(JSON.parse(r[2]));
    temp.getRange(i + 1, 4, 1, 2).setValues([[counts[c] || 0, c === winner]]); // D: 件数、E: 確定
  });
  return { counts, total, threshold, confirmed: winner };
}

// 修正の案(提案版: クラス1つ分のブロック)と、授業変更の案(臨時版: 1つの変更につき最大3つ)を出す。同じ案は1つにまとめる
function proposeResponse_(p) {
  let res;
  try {
    res = saveProposal_(p);
  } catch (e) {
    res = { error: String(e.message || e) };
  }
  return jsonpOut_(p.callback, res);
}

function saveProposal_(p) {
  const { key } = voterOf_(p.key);
  const candidate = JSON.stringify(JSON.parse(p.candidate));
  const base = p.date === BASE_DATE_;
  if (base && !Array.isArray(JSON.parse(candidate))) throw new Error('提案の形が違います');
  const ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('TIMETABLE_SHEET_ID'));
  const sheet = ss.getSheetByName(base ? '提案版' : '臨時版');
  const rows = sheet.getDataRange().getValues().slice(1).filter((r) => r[0] === p.date && r[1] === key);
  if (rows.some((r) => JSON.stringify(JSON.parse(r[2] || 'null')) === candidate)) return { added: false };
  if (!base && rows.length >= 3) throw new Error('この変更の案は3つまでです');
  sheet.appendRow([p.date, key, candidate, 0, false]); // D: 件数、E: 確定
  return { added: true };
}

// 学籍番号の先頭2桁が入学年度。アプリの gradeOf と同じ計算
function gradeOfId_(id) {
  const entry = 2000 + Number(String(id).slice(0, 2));
  const d = new Date();
  const month = Number(Utilities.formatDate(d, 'Asia/Tokyo', 'M'));
  const y = Number(Utilities.formatDate(d, 'Asia/Tokyo', 'yyyy'));
  const grade = (month >= 4 ? y : y - 1) - entry + 1;
  return grade >= 1 && grade <= 3 ? grade : null;
}

// この講座(学年・記号)のアプリ登録者の数
function countRegistrants_(letter, grade) {
  const url = 'https://firestore.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID + '/databases/(default)/documents:runQuery';
  const body = { structuredQuery: { from: [{ collectionId: 'users' }], where: { fieldFilter: { field: { fieldPath: 'courseLetter' }, op: 'EQUAL', value: { stringValue: letter } } } } };
  const rows = JSON.parse(UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(body), headers: { Authorization: 'Bearer ' + getFirestoreToken_() }, muteHttpExceptions: true }).getContentText());
  return rows.filter((r) => r.document && gradeOfId_(r.document.name.split('/').pop()) === grade).length;
}

function fsGetDoc_(path) {
  const url = 'https://firestore.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID + '/databases/(default)/documents/' + path;
  const res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + getFirestoreToken_() }, muteHttpExceptions: true });
  return res.getResponseCode() === 200 ? JSON.parse(res.getContentText()) : null;
}
