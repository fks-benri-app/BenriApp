// ==================================================
// リマインド(課題の期限・未読のお知らせ)
//
// ・保存時に、期限を dueAt、既読を read(false)、送信済みの印を reminded / unreadNotified として保存する
// ・毎時のトリガー(setupDueReminderTrigger で設定)で次の2つを実行する
//   1. sendDueReminders: 課題の期限の知らせ。生徒ごとの「何日前」(notifyPrefs.remindAssignment)に合う課題を、JST の18時以降に送る
//   2. sendUnreadReminders: 未読のお知らせの再通知。受け取ってから、生徒ごとの時間(notifyPrefs.remindUnread)がたったら送る
// ・授業をオフにしている生徒には送らない(印だけ立てて、二度と見ない)
// ・送った印は、その生徒のお知らせ(users/{ID}/announcements/{docId})に付く。生徒ごとに別なので、二重に送らない
//
// 注意: この機能を入れる前に保存されたお知らせには、dueAt や read が無いため、対象にならない
// 注意: 検索には Firestore の複合インデックスが要る(初回の実行時にエラーのリンクから作成する)
//   ・sendDueReminders:    reminded(==), dueAt(範囲)            → (reminded, dueAt)
//   ・sendUnreadReminders: read(==), unreadNotified(==), receivedAt(範囲) → (read, unreadNotified, receivedAt)
// 読み取りを減らすための決まり:
//   ・送った・対象外と決まったお知らせには、必ず印(reminded / unreadNotified)を付ける。印の付いたものは検索に出ない
//   ・トリガーは 課題の期限=毎日18時、未読=3時間ごと(setupDueReminderTrigger を参照)
// ==================================================
const REMIND_HOUR_JST = 18;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const JST_OFFSET = '+09:00';

// 期限の文字列(例: 「11月1日(日) 23:59」「2026年11月1日 15:00」)を、期限の日時(Date)にする。
// 解析できなければ null。pure な関数(テストしやすいように、現在時刻を引数で受ける)
function parseDueDate_(text, nowMs) {
  const s = String(text || '');
  const md = s.match(/(?:(\d{4})年\s*)?(\d{1,2})月\s*(\d{1,2})日/);
  if (!md) return null;
  const jstNow = new Date(nowMs + 9 * HOUR_MS);
  const year = md[1] ? Number(md[1]) : jstNow.getUTCFullYear();
  const month = Number(md[2]);
  const day = Number(md[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null; // 12月32日のような入力は、解析しない
  const tm = s.match(/(\d{1,2}):(\d{2})/);
  const hh = tm ? Number(tm[1]) : 23;
  const mm = tm ? Number(tm[2]) : 59;
  const build = function (y) { return new Date(Date.UTC(y, month - 1, day, hh - 9, mm)); }; // JST → UTC
  let due = build(year);
  // 年の書き方が無く、今より半年以上前になるときは、翌年の日付とみなす(12月の投稿に1月の期限が付く場合)
  if (!md[1] && due.getTime() < nowMs - 183 * DAY_MS) due = build(year + 1);
  return isNaN(due.getTime()) ? null : due;
}

// 保存する項目(期限が解析できた課題だけ、dueAt と reminded を付ける)
function dueFields_(rec) {
  const due = parseDueDate_(rec.dueDate, Date.now());
  if (!due) return {};
  return {
    dueAt: { timestampValue: due.toISOString() },
    reminded: { booleanValue: false },
  };
}

// JST の日付(yyyy-MM-dd)と、その日の0時(ミリ秒)
function jstDateOf_(ms) { return Utilities.formatDate(new Date(ms), 'Asia/Tokyo', 'yyyy-MM-dd'); }
function jstMidnight_(ymd) { return new Date(ymd + 'T00:00:00' + JST_OFFSET).getTime(); }
function jstHourOf_(ms) { return Number(Utilities.formatDate(new Date(ms), 'Asia/Tokyo', 'H')); }

// Firestore の条件(fieldFilter)
function ff_(field, op, value) {
  return { fieldFilter: { field: { fieldPath: field }, op: op, value: value } };
}
function tsv_(ms) { return { timestampValue: new Date(ms).toISOString() }; }

// 授業の投稿から、条件に合うものを探す(collection group)
function queryCoursePosts_(filters) {
  const res = fsRequest_(
    'https://firestore.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID + '/databases/(default)/documents:runQuery',
    'POST',
    {
      structuredQuery: {
        from: [{ collectionId: 'posts', allDescendants: true }],
        where: { compositeFilter: { op: 'AND', filters: filters } },
      },
    }
  );
  if (res.getResponseCode() !== 200) throw new Error('授業の投稿の検索に失敗: ' + res.getContentText());
  return JSON.parse(res.getContentText())
    .filter(function (row) { return row.document; })
    .map(function (row) {
      const f = row.document.fields || {};
      const str = function (k) { return (f[k] && f[k].stringValue) || ''; };
      const ref = parsePostLink_(str('link'));
      return {
        postKey: ref ? ref.postKey : '',
        courseId: ref ? ref.courseId : '',
        courseName: str('courseName'),
        title: str('title'),
        deleted: !!(f.deleted && f.deleted.booleanValue),
        dueAtMs: f.dueAt && f.dueAt.timestampValue ? Date.parse(f.dueAt.timestampValue) : NaN,
      };
    })
    .filter(function (p) { return p.postKey; });
}

// 同じ実行の中で、生徒の設定を何度も読まないための箱
function prefsCacheFor_(cache, studentId) {
  if (!cache[studentId]) cache[studentId] = getNotifyPrefs_(studentId);
  return cache[studentId];
}

// 課題の期限の知らせ。毎日18時のトリガーから1回だけ呼ぶ(1日1回なので、送った印は付けない)。
// 期限が「明日から3日後の0時まで」の授業の投稿について、会員のうち、設定の「何日前」に当たる人に送る
function sendDueReminders() {
  // 手動で何度も呼ばれて再送されないよう、前回から20時間あける(トリガーは毎日1回)
  const props = PropertiesService.getUserProperties();
  const last = Number(props.getProperty('lastDueRemindMs') || 0);
  if (Date.now() - last < 20 * 60 * 60 * 1000) return;
  props.setProperty('lastDueRemindMs', String(Date.now()));
  const now = Date.now();
  const todayStart = jstMidnight_(jstDateOf_(now));
  const posts = queryCoursePosts_([
    ff_('dueAt', 'GREATER_THAN_OR_EQUAL', tsv_(todayStart + DAY_MS)),
    ff_('dueAt', 'LESS_THAN', tsv_(todayStart + 4 * DAY_MS)),
  ]);
  posts.forEach(function (p) {
    if (p.deleted || isNaN(p.dueAtMs)) return;
    // 期限の日の0時と、今日の0時の差(日数)が、設定の「何日前」と同じなら送る
    const daysUntil = Math.round((jstMidnight_(jstDateOf_(p.dueAtMs)) - todayStart) / DAY_MS);
    const members = listMembers_(p.courseId);
    const prefsById = getNotifyPrefsMany_(members);
    members.forEach(function (id) {
      const prefs = prefsById[id] || NOTIFY_PREFS_DEFAULT;
      if (!prefs.remindAssignment.on || prefs.remindAssignment.daysBefore !== daysUntil) return;
      if (!notifyAllowed_(prefs, p.courseId)) return;
      try {
        sendPushToStudent_(id, p.courseName || '課題', '明日が期限: ' + p.title, APP_URL + '?open=' + encodeURIComponent(p.postKey));
      } catch (e) {
        console.error('期限の知らせに失敗(' + p.postKey + '): ' + e);
      }
    });
  });
}

// 未読のお知らせの再通知。3時間ごとのトリガーから呼ぶ。Realtime Database の未読の一覧から、設定の時間がたったものを送る。
// 既読になると、アプリがその印を消す(消えていれば、もう送らない)
function sendUnreadReminders() {
  // 手動で何度も呼ばれて再送されないよう、前回から2時間あける(トリガーは3時間ごと)
  const props = PropertiesService.getUserProperties();
  const last = Number(props.getProperty('lastUnreadRemindMs') || 0);
  if (Date.now() - last < 2 * 60 * 60 * 1000) return;
  props.setProperty('lastUnreadRemindMs', String(Date.now()));
  const now = Date.now();
  const all = rtdbGet_('unread') || {};
  const ids = Object.keys(all);
  const prefsById = getNotifyPrefsMany_(ids);
  ids.forEach(function (id) {
    const items = all[id] || {};
    const prefs = prefsById[id] || NOTIFY_PREFS_DEFAULT;
    Object.keys(items).forEach(function (key) {
      const u = items[key];
      if (!u || typeof u.at !== 'number') return;
      if (now - u.at > UNREAD_MAX_AGE_MS) return unreadRemove_(id, key);
      if (u.notified || !prefs.remindUnread.on) return;
      if (now - u.at < prefs.remindUnread.afterHours * HOUR_MS) return; // まだ時間がたっていない
      if (!notifyAllowed_(prefs, String(u.course))) return;
      try {
        const sent = sendPushToStudent_(id, u.heading || 'お知らせ', '未読のお知らせ: ' + u.title, u.url);
        if (sent.ok) rtdbPut_(['unread/' + encodeURIComponent(id) + '/' + key + '/notified'], true);
      } catch (e) {
        console.error('未読の再通知に失敗(' + key + '): ' + e);
      }
    });
  });
}

function setupDueReminderTrigger() {
  assertAdmin_();
  const names = ['sendDueReminders', 'sendUnreadReminders', 'pruneReadState'];
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (names.indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendDueReminders').timeBased().everyDays(1).atHour(REMIND_HOUR_JST).create();
  ScriptApp.newTrigger('sendUnreadReminders').timeBased().everyHours(3).create();
  ScriptApp.newTrigger('pruneReadState').timeBased().everyDays(1).atHour(3).create();
}
