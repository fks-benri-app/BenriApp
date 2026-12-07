// 通知の送信(ここだけを通す)。登録トークンがある生徒へ、FCM で送る。
// 呼び出し側(新着・まとめ通知・共有通知・リマインダー)は FCM を直接呼ばない。

/**
 * 1人に送る。
 * @returns {{ ok: boolean, via: 'fcm'|'none' }} ok は、どこかの端末へ送れたかどうか
 */
function sendPushToStudent_(studentId, title, body, url, data) {
  const sent = fcmSendToStudent_(studentId, title, body, url, data);
  recordPushResult_(studentId, sent > 0);
  return { ok: sent > 0, via: sent > 0 ? 'fcm' : 'none' };
}

/**
 * 複数人に送る(授業の共有通知)。登録トークンの無い生徒には届かない。
 * @returns {{ ok: boolean }} 常に true(送れなかった生徒は、ここではやり直さない)
 */
// 共有通知の宛先の端末。CacheService に30分覚える(同じ生徒へ何件送っても、Firestore は1回)
const PUSH_TOKEN_CACHE_SEC = 1800;
function fcmTokensCached_(studentId, fresh) {
  const key = 'fcmtok:' + studentId; // reminder-push.gs と同じ鍵・同じ形
  const cache = CacheService.getScriptCache();
  if (!fresh) {
    try {
      const hit = cache.get(key);
      if (hit) {
        const list = JSON.parse(hit);
        if (Array.isArray(list) && list.length > 0) return list;
      }
    } catch (e) { /* 覚えが壊れていれば読み直す */ }
  }
  try {
    const tokens = fsListDocs_('/users/' + encodeURIComponent(studentId) + '/fcmTokens')
      .map(function (d) { return (d.fields || {}).token ? d.fields.token.stringValue : null; })
      .filter(Boolean);
    try { cache.put(key, JSON.stringify(tokens), PUSH_TOKEN_CACHE_SEC); } catch (e) { /* 覚えられなくても続ける */ }
    return tokens;
  } catch (e) {
    console.error('FCMトークンの読み込みに失敗: ' + e);
    return [];
  }
}

// 与えられた端末へ送る。送れた数を返す
function pushToTokens_(tokens, title, body, url, data) {
  if (!USE_FCM) return 0;
  let sent = 0;
  tokens.forEach(function (token) {
    try {
      const r = fcmSend_({ token: token }, title, body, url, data);
      if (r.ok) sent++;
      else console.error('FCM送信失敗(' + r.code + ')');
    } catch (e) {
      console.error('FCM送信に失敗: ' + e);
    }
  });
  return sent;
}

function sendPushToStudents_(studentIds, title, body, url, data) {
  let none = 0;
  studentIds.forEach(function (id) {
    let tokens = fcmTokensCached_(id, false);
    let sent = pushToTokens_(tokens, title, body, url, data);
    if (sent === 0) {
      // 覚えた端末では届かなかった。Firestore から取り直して、もう一度だけ送る
      tokens = fcmTokensCached_(id, true);
      if (tokens.length > 0) sent = pushToTokens_(tokens, title, body, url, data);
    }
    if (sent === 0) none++;
  });
  if (none > 0) console.error('FCM のトークンがなく、送れなかった生徒: ' + none + '人');
  return { ok: true };
}
