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

function castTimetableVote_(p) {
  // 送り主は、学校のアカウントで確かめる(appscript.json: 実行は利用者・ドメイン内のみ)
  const info = parseStudentId_(Session.getActiveUser().getEmail());
  if (!info) throw new Error('学校のアカウントではありません');
  const me = info.studentId;
  const grade = gradeOfId_(me);
  const user = fsGetDoc_('users/' + me);
  const letter = user && user.fields && user.fields.courseLetter ? user.fields.courseLetter.stringValue : '';
  const key = grade === 1 ? '1-' + Number(me.slice(2, 4)) : grade ? grade + '-' + letter : '';
  if (!key || key !== p.key) throw new Error('この表には投票できません');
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
  const temp = ss.getSheetByName('臨時版');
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
