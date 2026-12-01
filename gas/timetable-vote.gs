// 臨時版の投票と、修正・案の出し方。本人確認と登録者数はここで行い、シートへの書き込みは書き込み専用の GAS(gas-writer/)に任せる。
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

// 送り主(学校のアカウント)が、この鍵の表の名簿に入っているかを確かめる。名簿は、1日1回 refreshRoster_ が作る(投票のたびに Firestore を読まない)
function voterOf_(wantedKey) {
  // appscript.json: 実行は利用者・ドメイン内のみ
  const info = parseStudentId_(Session.getActiveUser().getEmail());
  if (!info) throw new Error('学校のアカウントではありません');
  const ids = rosterOf_(wantedKey);
  if (!ids || ids.indexOf(info.studentId) < 0) throw new Error('この表には投票できません');
  return { me: info.studentId, key: wantedKey, total: ids.length };
}

function rosterOf_(key) {
  const v = PropertiesService.getScriptProperties().getProperty('roster:' + key);
  return v ? JSON.parse(v) : null;
}

// 名簿を作る: 生徒の番号を、表の鍵(1-1 / 2-A など)ごとに分けて、Script Properties に置く。1日1回(setupRosterTrigger_ で予約)
function refreshRoster_() {
  const groups = {};
  let token = '';
  do {
    const url = 'https://firestore.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID + '/databases/(default)/documents/users?pageSize=300' + (token ? '&pageToken=' + encodeURIComponent(token) : '');
    const res = JSON.parse(UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + getFirestoreToken_() }, muteHttpExceptions: true }).getContentText());
    (res.documents || []).forEach((d) => {
      const id = d.name.split('/').pop();
      const grade = gradeOfId_(id);
      const letter = d.fields && d.fields.courseLetter ? d.fields.courseLetter.stringValue : '';
      const key = grade === 1 ? '1-' + Number(id.slice(2, 4)) : grade && letter ? grade + '-' + letter : '';
      if (key) groups[key] = (groups[key] || []).concat([id]);
    });
    token = res.nextPageToken || '';
  } while (token);
  const props = PropertiesService.getScriptProperties();
  Object.keys(groups).forEach((k) => props.setProperty('roster:' + k, JSON.stringify(groups[k])));
}

// 1日1回、朝4時に refreshRoster_ を動かす(一度だけ手動で実行する)
function setupRosterTrigger_() {
  ScriptApp.getProjectTriggers().forEach((t) => { if (t.getHandlerFunction() === 'refreshRoster_') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('refreshRoster_').timeBased().everyDays(1).atHour(4).create();
}

function castTimetableVote_(p) {
  const { me, key, total } = voterOf_(p.key);
  const candidate = JSON.stringify(JSON.parse(p.candidate)); // 形をそろえて比べる
  return writerCall_('vote', { me, date: p.date, key, candidate, total, threshold: Math.ceil(total * VOTE_RATIO_) });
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
  if (p.date !== BASE_DATE_) return writerCall_('propose', { date: p.date, key, candidate });
  // 修正は、決定版と同じ表の形(クラス1つ分)で、提案版の同じ場所に書く
  const block = JSON.parse(candidate);
  if (!Array.isArray(block) || block.length !== 8 || block.some((r) => !Array.isArray(r) || r.length !== 7)) throw new Error('提案の形が違います');
  return writerCall_('propose', { date: p.date, key, candidate, range: blockRangeOfKey_(key), block });
}

// 書き込み専用の GAS(ボットのアカウントの持ち物)を呼ぶ。合言葉は、この GAS のスクリプトプロパティだけに置く
function writerCall_(op, args) {
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperty('WRITER_URL');
  const secret = props.getProperty('WRITER_SECRET');
  if (!url || !secret) throw new Error('書き込みの設定がありません(WRITER_URL / WRITER_SECRET)');
  const res = JSON.parse(UrlFetchApp.fetch(url, { method: 'post', contentType: 'text/plain', payload: JSON.stringify({ secret, op, args }), muteHttpExceptions: true }).getContentText());
  if (res.error) throw new Error(res.error);
  return res;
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
