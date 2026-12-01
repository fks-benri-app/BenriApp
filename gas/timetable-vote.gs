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

// 登録者数は、Firestore を数えるのが遅いので、10分だけ覚える(しきい値の誤差は少しまで)
function registrantsCached_(letter, grade) {
  const cache = CacheService.getScriptCache();
  const k = 'reg:' + grade + letter;
  const hit = cache.get(k);
  if (hit) return Number(hit);
  const n = countRegistrants_(letter, grade);
  cache.put(k, String(n), 600);
  return n;
}

function castTimetableVote_(p) {
  const { me, grade, letter, key } = voterOf_(p.key);
  const candidate = JSON.stringify(JSON.parse(p.candidate)); // 形をそろえて比べる
  const total = registrantsCached_(letter, grade);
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
