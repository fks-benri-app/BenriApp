// 通知の設定と会員の写し(Realtime Database の prefs と members)。GAS は Firestore を何度も読まないために、ここから読む。
// ・prefs/{生徒ID}: アプリが設定を保存するたびに書く(normalizePrefs と同じ形)
// ・members/{授業ID}/{生徒ID}: 授業に入ったときに ensureMember_ が書く
// 初回だけ backfillRtdbMirror を手で実行して、今の分を写す。

// 写しの設定を、GAS で使う形にする。無ければ既定値(すべてオン)
function prefsFromMirror_(v) {
  if (!v || typeof v !== 'object') return NOTIFY_PREFS_DEFAULT;
  const a = v.remindAssignment || {};
  const u = v.remindUnread || {};
  return {
    offCourses: Array.isArray(v.offCourses) ? v.offCourses : [],
    remindAssignment: { on: a.on !== false, daysBefore: [1, 2, 3].indexOf(a.daysBefore) >= 0 ? a.daysBefore : 1 },
    remindUnread: { on: u.on !== false, afterHours: [12, 24, 72].indexOf(u.afterHours) >= 0 ? u.afterHours : 24 },
    remindClass: { on: !v.remindClass || v.remindClass.on !== false },
    remindClassOff: Array.isArray(v.remindClassOff) ? v.remindClassOff.filter(function (x) { return typeof x === 'string'; }) : [],
  };
}

// 手で1回実行する。Firestore の users(通知の設定)と、courses/*/members(会員)を、RTDB に写す
function backfillRtdbMirror() {
  const prefs = {};
  let pageToken = '';
  do {
    const res = fsRequest_(
      fsDocUrl_('/users') + '?pageSize=300&mask.fieldPaths=notifyPrefs' + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''),
      'get'
    );
    if (res.getResponseCode() !== 200) throw new Error('users の読み取りに失敗: ' + res.getContentText());
    const json = JSON.parse(res.getContentText());
    (json.documents || []).forEach(function (d) {
      if (!d.fields || !d.fields.notifyPrefs) return;
      prefs[decodeURIComponent(d.name.split('/').pop())] = notifyPrefsFrom_(d.fields);
    });
    pageToken = json.nextPageToken || '';
  } while (pageToken);
  rtdbPut_(['prefs'], prefs);

  const members = {};
  const res = fsRequest_(
    'https://firestore.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID + '/databases/(default)/documents:runQuery',
    'POST',
    { structuredQuery: { from: [{ collectionId: 'members', allDescendants: true }] } }
  );
  if (res.getResponseCode() !== 200) throw new Error('members の読み取りに失敗: ' + res.getContentText());
  JSON.parse(res.getContentText()).forEach(function (row) {
    if (!row.document) return;
    const parts = row.document.name.split('/'); // …/documents/courses/{授業ID}/members/{生徒ID}
    const courseId = decodeURIComponent(parts[parts.indexOf('courses') + 1]);
    const studentId = decodeURIComponent(parts[parts.length - 1]);
    (members[courseId] = members[courseId] || {})[studentId] = true;
  });
  rtdbPut_(['members'], members);
}
