// Firestore の読み取りを、呼び出し元ごと・日ごとに数える(計測用。見積もりを確かめたら消す)
// 数えるのは fsRequest_ を通る読み取り(GET・runQuery・batchGet)。直接 UrlFetchApp を使う一回限りの処理は数えない。
// 呼び出し元の名前は setReadLabel_ で決める。同じ実行の中では、最後に決めた名前が次の読み取りまで続く。
// 保存先はこのプロジェクトの ScriptProperties(プロジェクトごとの数になる。全体は各プロジェクトの値を足す)。
let READ_LABEL_ = 'other';

function setReadLabel_(label) {
  READ_LABEL_ = label;
}

function readStatsKey_() {
  return 'readStats:' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
}

// 読み取りの件数を足す(ロックを取って、同時の実行で数が消えないようにする)
function countReads_(n) {
  if (!n || n < 1) return;
  const lock = LockService.getScriptLock();
  const got = lock.tryLock(5000);
  try {
    const props = PropertiesService.getScriptProperties();
    const key = readStatsKey_();
    const stats = JSON.parse(props.getProperty(key) || '{}');
    stats[READ_LABEL_] = (stats[READ_LABEL_] || 0) + n;
    props.setProperty(key, JSON.stringify(stats));
  } finally {
    if (got) lock.releaseLock();
  }
}

// 1回の応答で何件読んだか(文書の件数。読めなかったものも1件として数える)
function readCountOf_(url, res) {
  try {
    const body = JSON.parse(res.getContentText() || 'null');
    if (url.indexOf(':runQuery') >= 0) return Array.isArray(body) ? Math.max(1, body.filter(function (r) { return r.document; }).length) : 1;
    if (url.indexOf(':batchGet') >= 0) return Array.isArray(body && body.responses) ? Math.max(1, body.responses.length) : 1;
    if (body && Array.isArray(body.documents)) return Math.max(1, body.documents.length);
    return 1;
  } catch (e) {
    return 1;
  }
}

// 今日の読み取りの数を、呼び出し元ごとに記録(Logger)し、返す。エディタから実行する
function readStatsToday() {
  const stats = JSON.parse(PropertiesService.getScriptProperties().getProperty(readStatsKey_()) || '{}');
  const total = Object.keys(stats).reduce(function (a, k) { return a + stats[k]; }, 0);
  Logger.log('今日の読み取り(このプロジェクト): 合計 ' + total + ' 件');
  Logger.log(JSON.stringify(stats, null, 2));
  return stats;
}
