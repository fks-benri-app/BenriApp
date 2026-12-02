// 未読の印(Realtime Database の unread/{生徒ID}/{投稿の鍵})。生徒ごとのお知らせは書かず、未読の再通知に必要な分だけ置く。
// 鍵は投稿の鍵(授業ID.種類.投稿ID)を URL の形にしたもの。RTDB のキーに使えない「.」だけ %2E にする(アプリと同じ)。
const UNREAD_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000; // これより古い未読は、再通知せず消す(読み取りの量を抑える)

function unreadKey_(postKey) {
  return encodeURIComponent(postKey).replace(/\./g, '%2E');
}

// 生徒の未読を1件、覚える(受け取ったとき)。送るのに要る文面も、いっしょに置く
function markUnread_(studentId, postKey, receivedAt, info) {
  if (info.deleted) return;
  rtdbPut_(['unread/' + encodeURIComponent(studentId) + '/' + unreadKey_(postKey)], {
    at: new Date(receivedAt).getTime(),
    course: String(postKey).split('.')[0],
    heading: info.courseName || info.category || 'お知らせ',
    title: info.title || '',
    url: APP_URL + '?open=' + encodeURIComponent(postKey),
  });
}

function unreadRemove_(studentId, key) {
  rtdbPut_(['unread/' + encodeURIComponent(studentId) + '/' + key], null);
}

// Realtime Database の値を読む(無ければ null)
function rtdbGet_(path) {
  const token = getServiceToken_('RTDB_TOKEN', 'https://www.googleapis.com/auth/firebase.database');
  const res = UrlFetchApp.fetch(RTDB_URL_ + '/' + path + '.json', {
    headers: { Authorization: 'Bearer ' + token },
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error('Realtime Database の読み取りに失敗: ' + res.getContentText());
  return JSON.parse(res.getContentText());
}
