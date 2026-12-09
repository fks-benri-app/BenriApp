// ==================================================
// リマインドの通知(アプリを閉じていても届く)
// ==================================================
// 端末で設定したリマインドは、サーバー(RTDB の reminders/{生徒ID}/{お知らせの鍵})にも残る。
// この処理が 10 分ごとに見て、時刻を過ぎたものを FCM で知らせ、残りを消す。
// 通知を押すと ?open=お知らせID で、その投稿の詳細を開く(開いたら既読になる)。

// 期限が過ぎて、まだ送っていないものの上限(1回の実行で読む数)
const REMINDER_BATCH_MAX = 500;
// これより古いものは、送れなくても消す(端末の登録が無いまま残り続けないように)
const REMINDER_STALE_MS = 3 * 24 * 3600 * 1000;
// 生徒の登録トークンは、CacheService に30分覚える(実行のたびに Firestore を読まないため)
const TOKEN_CACHE_SEC = 1800;

function sendScheduledReminders() {
  setReadLabel_('sendScheduledReminders');
  const now = Date.now();
  // indexOn("at") を使い、時刻が今より前のものだけを取る(全員分を丸ごと読まない)
  const query = 'orderBy=' + encodeURIComponent('"at"') + '&endAt=' + now + '&limitToFirst=' + REMINDER_BATCH_MAX;
  const all = rtdbGet_('dueReminders', query) || {};

  // 生徒ごとにまとめる
  const byStudent = {};
  Object.keys(all).forEach(function (key) {
    const r = all[key];
    if (!r || typeof r.at !== 'number' || !r.id || !r.sid) return;
    (byStudent[r.sid] = byStudent[r.sid] || []).push({ key: key, r: r });
  });

  Object.keys(byStudent).forEach(function (studentId) {
    const items = byStudent[studentId];
    let tokens = fcmTokensOfStudent_(studentId, false); // 覚えがあればそれを使う(無ければ Firestore を1回読む)
    let sent = 0;
    if (tokens.length > 0) {
      let title, body, url, data;
      if (items.length === 1) {
        title = 'お知らせのリマインド';
        body = 'お知らせの時刻になりました。タップして内容を確認';
        url = APP_URL + '?open=' + encodeURIComponent(items[0].r.id);
        data = { docId: items[0].r.id };
      } else {
        // 同じ時刻に複数件あれば、1通にまとめる
        title = 'お知らせのリマインド';
        body = items.length + '件のお知らせの時刻になりました';
        url = APP_URL;
        data = {};
      }
      sent = fcmSendToTokens_(tokens, title, body, url, data);
      if (sent === 0) {
        // 覚えたトークンでは届かなかった(端末が変わった等)。Firestore から取り直して、もう一度だけ送る
        tokens = fcmTokensOfStudent_(studentId, true);
        if (tokens.length > 0) sent = fcmSendToTokens_(tokens, title, body, url, data);
      }
      recordPushResult_(studentId, sent > 0);
    }
    items.forEach(function (it) {
      // 送れた、または古すぎて送れないものは消す。送れなかったものは、次の回で送り直す
      if (sent > 0 || now - it.r.at > REMINDER_STALE_MS) {
        rtdbRequest_('delete', 'dueReminders/' + it.key);
      }
    });
  });
}

// 生徒の登録トークン。fresh が false で覚えがあれば、Firestore を読まない。
// 覚えが無い・空のときだけ読む(空なら、新しく登録された端末が無いか読み直す)。読めたものだけを覚える。
function fcmTokensOfStudent_(studentId, fresh) {
  const key = 'fcmtok:' + studentId;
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
    try { cache.put(key, JSON.stringify(tokens), TOKEN_CACHE_SEC); } catch (e) { /* 覚えられなくても続ける */ }
    return tokens;
  } catch (e) {
    console.error('FCMトークンの読み込みに失敗: ' + e);
    return [];
  }
}

// 与えられたトークンへ送る。送れた数を返す(USE_FCM が無効なら 0)
function fcmSendToTokens_(tokens, title, body, url, data) {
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

// 10分ごとに sendScheduledReminders を動かす trigger を作る(一度だけ手で実行する。作り直しても重複しない)
function setupReminderPushTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendScheduledReminders') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendScheduledReminders').timeBased().everyMinutes(10).create();
}
