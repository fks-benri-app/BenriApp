// ==================================================
// リマインドの通知(アプリを閉じていても届く)
// ==================================================
// 端末で設定したリマインドは、サーバー(RTDB の reminders/{生徒ID}/{お知らせの鍵})にも残る。
// この処理が 10 分ごとに見て、時刻を過ぎたものを FCM で知らせ、残りを消す。
// 通知を押すと ?open=お知らせID で、その投稿の詳細を開く(開いたら既読になる)。

function sendScheduledReminders() {
  const all = rtdbGet_('reminders') || {};
  const now = Date.now();
  Object.keys(all).forEach(function (studentId) {
    const list = all[studentId] || {};
    Object.keys(list).forEach(function (key) {
      const r = list[key];
      if (!r || typeof r.at !== 'number' || r.at > now || !r.id) return;
      try {
        sendPushToStudent_(
          studentId,
          'お知らせのリマインド',
          'お知らせの時刻になりました。タップして内容を確認',
          APP_URL + '?open=' + encodeURIComponent(r.id),
          { docId: r.id }
        );
      } catch (e) {
        console.error('リマインドの通知に失敗: ' + e);
        return; // 失敗したものは消さず、次の回で送り直す
      }
      rtdbRequest_('delete', 'reminders/' + studentId + '/' + key);
    });
  });
}

// 10分ごとに sendScheduledReminders を動かす trigger を作る(一度だけ手で実行する。作り直しても重複しない)
function setupReminderPushTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendScheduledReminders') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendScheduledReminders').timeBased().everyMinutes(10).create();
}
