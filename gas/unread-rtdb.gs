// 未読の印(Realtime Database の unread/{生徒ID}/{投稿の鍵})。生徒ごとのお知らせは書かず、未読の再通知に必要な分だけ置く。
// 鍵は投稿の鍵(授業ID.種類.投稿ID)を URL の形にしたもの。RTDB のキーに使えない「.」を「,」、「%」を「~」にする(アプリの readKeyOf と同じ)。
const UNREAD_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // これより古い未読は、再通知せず消す(既読の印も、同じ期間だけ残す)

function unreadKey_(postKey) {
  return encodeURIComponent(postKey).replace(/[.%]/g, function (c) { return c === '.' ? ',' : '~'; });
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

// 既読の印(state/{生徒ID}/{鍵} = 投稿の受け取った時刻)のうち、7日より古いものを消す。毎日1回のトリガーから呼ぶ
function pruneReadState() {
  setReadLabel_('pruneReadState');
  const now = Date.now();
  const all = rtdbGet_('state') || {};
  Object.keys(all).forEach(function (id) {
    const marks = all[id] || {};
    const patch = {};
    Object.keys(marks).forEach(function (key) {
      if (typeof marks[key] === 'number' && now - marks[key] > UNREAD_MAX_AGE_MS) patch[key] = null;
    });
    if (Object.keys(patch).length === 0) return;
    try {
      rtdbPatch_('state/' + encodeURIComponent(id), patch);
    } catch (e) {
      console.error('既読の印の掃除に失敗(' + id + '): ' + e);
    }
  });
}

// Realtime Database の REST は、firebase.database だけでは「Unauthorized request.」で拒否されるため、
// userinfo.email も付ける。キャッシュの名前も変えて、古い(scope の少ない)トークンを使わないようにする
const RTDB_SCOPES_ = 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email';
const RTDB_TOKEN_CACHE_ = 'RTDB_TOKEN2';

// Realtime Database へ要求する。401(Unauthorized)のときは、キャッシュのトークンを捨てて、取り直し、1回だけ再試行する。
// 一時的に拒否されても、投稿の保存と通知が止まらないようにするため。
// method は 'get' | 'put' | 'patch'。payload が無いときは本文を付けない。
function rtdbRequest_(method, path, payload, query) {
  const url = RTDB_URL_ + '/' + path + '.json' + (query ? '?' + query : '');
  let res = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt === 1) CacheService.getScriptCache().remove(RTDB_TOKEN_CACHE_); // 2回目は、新しいトークンで送る
    const token = getServiceToken_(RTDB_TOKEN_CACHE_, RTDB_SCOPES_);
    const opts = { method: method, headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true };
    if (payload !== undefined) {
      opts.contentType = 'application/json';
      opts.payload = JSON.stringify(payload);
    }
    res = UrlFetchApp.fetch(url, opts);
    if (res.getResponseCode() !== 401) break;
  }
  return res;
}

// Realtime Database の値を一部だけ書き換える(PATCH。null の項目は消える)
function rtdbPatch_(path, value) {
  const res = rtdbRequest_('patch', path, value);
  if (res.getResponseCode() >= 300) throw new Error(res.getContentText());
}

// Realtime Database の値を読む(無ければ null)
function rtdbGet_(path, query) {
  const res = rtdbRequest_('get', path, undefined, query);
  if (res.getResponseCode() !== 200) throw new Error('Realtime Database の読み取りに失敗(' + path + '): ' + res.getContentText()); // どの場所で失敗したかをログに残す
  return JSON.parse(res.getContentText());
}
