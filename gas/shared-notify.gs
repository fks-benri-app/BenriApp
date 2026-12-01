// ==================================================
// 授業の中での通知の共有  ※ Code.gs の末尾に貼り付ける(組み込む場所は別紙の「組み込み手順」)
//
// これまで: 全員の GAS が、同じ投稿を別々に見つけて、別々に送っていた。
// これから: 最初に見つけた1人が、その授業の全員分をまとめて送る。ほかの人は、送られたことを確認して、送らない。
//
// 流れ
//  1. 投稿のリンク(.../c/授業ID/p/投稿ID)から、全員で同じになる鍵 postKey を作る。
//  2. Firestore に posts/{postKey} を「新規作成」する。すでにあれば 409 になる → 1人だけが先に取れる。
//  3. 先に取った人: 授業のメンバー全員の users/{ID}/announcements/{postKey} を書き、登録トークンのある全員に1回だけ送る。
//  4. 取れなかった人: 送信が終わっていて、自分が送り先に入っていれば、何もしない。
//     ・自分が入っていない / 2分たっても終わらない / 失敗した → 自分で送る(通知を取りこぼさない)
//  メンバーは、その授業の投稿を自分のメールで見つけた人(courses/{授業ID}/members/{ID})。
//
// 注意: 先生が一部の生徒だけに出した投稿も、その授業の全員に届く(「授業の全員に同期する」を選んだため)。
// Firestore の TTL ポリシーで、コレクション posts のフィールド expireAt を設定すると、古い記録が自動で消える。
// ==================================================
const SHARE_CLAIM_STALE_MS = 2 * 60 * 1000;     // 送る役が、この時間たっても終わらなければ、自分で送る
const SHARE_PENDING_MAX_MS = 10 * 60 * 1000;    // 待つのは、最大でこの時間まで
const SHARE_PENDING_DROP_MS = 30 * 60 * 1000;   // これより古い待ち分は、あきらめる
const SHARE_RECORD_TTL_DAYS = 14;

function fsDocUrl_(path) {
  return 'https://firestore.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID +
    '/databases/(default)/documents' + path;
}

function fsRequest_(url, method, bodyObj) {
  const opts = {
    method: method,
    headers: { Authorization: 'Bearer ' + getFirestoreToken_() },
    muteHttpExceptions: true,
  };
  if (bodyObj) {
    opts.contentType = 'application/json';
    opts.payload = JSON.stringify(bodyObj);
  }
  return UrlFetchApp.fetch(url, opts);
}

// Classroom の投稿リンクから、全員で同じになる鍵を作る。作れなければ null(これまでどおりの通知にする)
function parsePostLink_(link) {
  const m = String(link || '').match(/\/c\/([^/]+)\/(p|a|m|sa)\/([^/?#]+)/);
  if (!m) return null;
  return { courseId: decodeCourseId_(m[1]), postId: m[3], postKey: m[1] + '.' + m[2] + '.' + m[3] };
}

// 授業 ID は、リンクでは base64 になっていることがある(数字の授業 ID に直す)。数字のままなら、そのまま
function decodeCourseId_(s) {
  return /^\d+$/.test(s) ? s : decodeClassroomId_(s);
}

// この授業のメンバーとして、自分を登録(初回だけ。登録ずみなら何もしない)
// この授業の名簿(courses/{授業ID}/members)と、生徒の所属(users/{生徒ID}/courses)を、1回のまとめ書きで記録する。
// 2つは同じ事実なので、必ず一緒に書く(片方だけ残らないように)。登録ずみなら何もしない。
// flag 名を変えてあるので、以前に片方だけ書かれた生徒も、1回やり直して揃う(補う)。
function ensureMember_(studentId, courseId) {
  const props = PropertiesService.getUserProperties();
  const flag = 'memberCourse2_' + courseId;
  if (props.getProperty(flag) === '1') return;
  const now = new Date().toISOString();
  const res = fsCommit_([
    joinWrite_('/courses/' + encodeURIComponent(courseId) + '/members/' + encodeURIComponent(studentId), now),
    joinWrite_('/users/' + encodeURIComponent(studentId) + '/courses/' + encodeURIComponent(courseId), now),
  ]);
  if (res.getResponseCode() >= 300) {
    console.error('所属の記録失敗(あとで再試行): ' + res.getContentText());
    return;
  }
  props.setProperty(flag, '1');
}

// 文書の joinedAt だけを書く(まとめ書きの1件分)
function joinWrite_(path, iso) {
  return {
    update: { name: 'projects/' + FIRESTORE_PROJECT_ID + '/databases/(default)/documents' + path, fields: { joinedAt: { timestampValue: iso } } },
    updateMask: { fieldPaths: ['joinedAt'] },
  };
}

// 複数の書き込みを、全部書けるか、全部書けないかの単位で送る(Firestore の commit)
function fsCommit_(writes) {
  const url = 'https://firestore.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID + '/databases/(default)/documents:commit';
  return fsRequest_(url, 'post', { writes: writes });
}

// 在籍の授業(Classroom の授業一覧)を、メンバーとして記録する。
// 投稿のメールが来た授業だけでは、授業の全員・全授業が揃わないため(見えない授業、通知の取りこぼし)。
// 6時間に1回だけ読む(見回りの回数ぶん Classroom を呼ばない)。
const COURSES_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
function syncCourses_(studentId) {
  const props = PropertiesService.getUserProperties();
  if (Date.now() - Number(props.getProperty('coursesSyncedMs') || 0) < COURSES_SYNC_INTERVAL_MS) return;
  let token = '';
  do {
    const opts = { courseStates: ['ACTIVE'], pageSize: 100 };
    if (token) opts.pageToken = token;
    const res = Classroom.Courses.list(opts);
    (res.courses || []).forEach(function (c) {
      try { ensureMember_(studentId, c.id); } catch (e) { console.error(e); } // 失敗した授業は、次回(6時間後)にもう一度試す
    });
    token = res.nextPageToken || '';
  } while (token);
  props.setProperty('coursesSyncedMs', String(Date.now()));
}

// アプリから呼ばれたとき、本人の権限で在籍の授業を記録する。生徒ごとの見回りが古くても、アプリを開けば揃う。
function syncCoursesForCaller_() {
  const info = parseStudentId_(Session.getActiveUser().getEmail());
  if (!info) throw new Error('学校のアカウントではありません');
  let token = '';
  let count = 0;
  do {
    const opts = { courseStates: ['ACTIVE'], pageSize: 100 };
    if (token) opts.pageToken = token;
    const res = Classroom.Courses.list(opts);
    (res.courses || []).forEach(function (c) {
      try { ensureMember_(info.studentId, c.id); count++; } catch (e) { console.error(e); }
    });
    token = res.nextPageToken || '';
  } while (token);
  return { count: count };
}

function coursesResponse_(p) {
  let res;
  try {
    res = syncCoursesForCaller_();
  } catch (e) {
    res = { error: String(e.message || e) };
  }
  return jsonpOut_(p.callback, res);
}

// JSONP の応答(callback が無ければ JSON のまま)
function jsonpOut_(callback, obj) {
  const cb = /^[A-Za-z_$][\w$]*$/.test(callback || '') ? callback : '';
  const body = JSON.stringify(obj);
  return ContentService.createTextOutput(cb ? cb + '(' + body + ')' : body)
    .setMimeType(ContentService.MimeType.JAVASCRIPT);
}

// 授業のメンバー(生徒ID)の一覧
// 授業のメンバー一覧は CacheService に30分覚える(入れ替わりは少ない)。
// 覚えにない新入りは、送り先に入らないだけ。その人は自分の見回りで、取りこぼしなく自分に送る(notifyShared_ の後半)。
const MEMBERS_CACHE_SEC = 1800;
function listMembers_(courseId) {
  const cacheKey = 'members:' + courseId;
  try {
    const hit = CacheService.getScriptCache().get(cacheKey);
    if (hit) return JSON.parse(hit);
  } catch (e) { /* 覚えが壊れていれば、読み直す */ }
  const ids = listMembersRemote_(courseId);
  try { CacheService.getScriptCache().put(cacheKey, JSON.stringify(ids), MEMBERS_CACHE_SEC); } catch (e) { /* 覚えられなくても続ける */ }
  return ids;
}

function listMembersRemote_(courseId) {
  const ids = [];
  let pageToken = '';
  for (let i = 0; i < 5; i++) {
    const res = fsRequest_(
      fsDocUrl_('/courses/' + encodeURIComponent(courseId) + '/members') +
        '?pageSize=300&mask.fieldPaths=joinedAt' + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''),
      'get'
    );
    if (res.getResponseCode() !== 200) throw new Error('メンバー一覧の取得失敗: ' + res.getContentText());
    const json = JSON.parse(res.getContentText());
    (json.documents || []).forEach(function (d) { ids.push(decodeURIComponent(d.name.split('/').pop())); });
    pageToken = json.nextPageToken || '';
    if (!pageToken) break;
  }
  return ids;
}

// 投稿の「送る役」を取る。'won'(自分が取れた) / 'lost'(先に取られた) / 'error'(判断できない)
function claimPost_(postKey, studentId) {
  const expireAt = new Date(Date.now() + SHARE_RECORD_TTL_DAYS * 24 * 3600 * 1000).toISOString();
  const res = fsRequest_(
    fsDocUrl_('/posts') + '?documentId=' + encodeURIComponent(postKey),
    'post',
    {
      fields: {
        claimedBy: { stringValue: studentId },
        claimedAtMs: { integerValue: String(Date.now()) },
        expireAt: { timestampValue: expireAt },
      },
    }
  );
  const code = res.getResponseCode();
  if (code < 300) return 'won';
  if (code === 409) return 'lost'; // ALREADY_EXISTS
  console.error('送る役の取得に失敗: ' + code + ' ' + res.getContentText());
  return 'error';
}

// 送る役の記録を読む。無ければ null
function readClaim_(postKey) {
  const res = fsRequest_(fsDocUrl_('/posts/' + encodeURIComponent(postKey)), 'get');
  const code = res.getResponseCode();
  if (code === 404) return null;
  if (code !== 200) throw new Error('記録の取得失敗: ' + code + ' ' + res.getContentText());
  const f = JSON.parse(res.getContentText()).fields || {};
  const notified = ((f.notified && f.notified.arrayValue && f.notified.arrayValue.values) || [])
    .map(function (v) { return v.stringValue; });
  return {
    claimedAtMs: Number((f.claimedAtMs && f.claimedAtMs.integerValue) || 0),
    sentAtMs: f.sentAtMs ? Number(f.sentAtMs.integerValue) : 0,
    notified: notified,
  };
}

// 送り終わったことを記録(だれに送ったかも残す)
function markClaimSent_(postKey, notifiedIds) {
  const res = fsRequest_(
    fsDocUrl_('/posts/' + encodeURIComponent(postKey)) + '?updateMask.fieldPaths=sentAtMs&updateMask.fieldPaths=notified',
    'patch',
    {
      fields: {
        sentAtMs: { integerValue: String(Date.now()) },
        notified: { arrayValue: { values: notifiedIds.map(function (id) { return { stringValue: id }; }) } },
      },
    }
  );
  if (res.getResponseCode() >= 300) throw new Error('送信の記録に失敗: ' + res.getContentText());
}

// 複数の生徒の users/{ID}/announcements/{docId} にまとめて保存(saveAnnouncement_ と同じ項目)。
// 書けた生徒の ID だけを返す。opts(移行用): read=既読で書く、reminded=リマインド済みで書く、createOnly=既にあれば書かない。
const RTDB_URL_ = 'https://fks-benri-application-default-rtdb.asia-southeast1.firebasedatabase.app';

function saveAnnouncementsFor_(ids, docId, rec, opts) {
  opts = opts || {};
  if (ids.length === 0) return [];
  const str = function (v) { return { stringValue: v || '' }; };
  const due = dueFields_(rec);
  if (opts.reminded && due.reminded) due.reminded = { booleanValue: true };
  const body = JSON.stringify({
    fields: {
      category: str(rec.category),
      courseName: str(rec.courseName),
      title: str(rec.title),
      description: str(rec.description),
      dueDate: str(rec.dueDate),
      link: str(rec.link),
      teacher: str(rec.teacher),
      receivedAt: { timestampValue: new Date(rec.receivedAt).toISOString() },
      body: str(rec.body),
      attachments: str(JSON.stringify(rec.attachments || [])),
      rawBody: str(rec.rawBody),
      postTitle: str(rec.postTitle),
      deleted: { booleanValue: !!rec.deleted },
      ...due,
      read: { booleanValue: !!opts.read },
    },
  });
  const token = getFirestoreToken_();
  const requests = ids.map(function (id) {
    return {
      url: fsDocUrl_('/users/' + encodeURIComponent(id) + '/announcements/' + encodeURIComponent(docId)) +
        (opts.createOnly ? '?currentDocument.exists=false' : ''),
      method: 'patch',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: body,
      muteHttpExceptions: true,
    };
  });
  const responses = UrlFetchApp.fetchAll(requests);
  const ok = [];
  responses.forEach(function (r, i) {
    if (r.getResponseCode() < 300) ok.push(ids[i]);
    else console.error('お知らせの保存失敗(' + ids[i] + '): ' + r.getContentText());
  });
  return ok;
}

// Realtime Database の値を書く(paths は "courseSeq/授業ID" のような、書く場所の一覧)。失敗しても保存は済んでいるので続ける
function rtdbPut_(paths, value) {
  if (paths.length === 0) return;
  try {
    const token = getServiceToken_('RTDB_TOKEN', 'https://www.googleapis.com/auth/firebase.database');
    UrlFetchApp.fetchAll(paths.map(function (p) {
      return {
        url: RTDB_URL_ + '/' + p + '.json',
        method: 'put',
        contentType: 'application/json',
        headers: { Authorization: 'Bearer ' + token },
        payload: JSON.stringify(value),
        muteHttpExceptions: true,
      };
    }));
  } catch (e) {
    console.error('最後の時刻の保存に失敗: ' + e); // アプリは保険の時間で読み直す
  }
}

// 通知の文面(notifyFresh_ と同じ)
function buildMessage_(item) {
  const info = item.info;
  return {
    heading: info.courseName || info.category, // タイトルは授業名だけ
    body: info.title, // 本文は投稿タイトルだけ(期限・本文は通知に入れない)
    url: APP_URL + '?open=' + encodeURIComponent(item.docId),
    data: {
      docId: item.docId,
      category: info.category,
      courseName: info.courseName,
      title: info.title,
    },
  };
}

// 新着1件の通知を、授業の中で共有する。
// true を返したら、この投稿の通知は済んだ(自分で送らなくてよい)。false なら、これまでどおり自分に送る。
function notifyShared_(studentId, item) {
  const ref = parsePostLink_(item.info.link);
  if (!ref || item.docId !== ref.postKey || !item.rec) return false;

  // 授業単位の投稿は、送る役を取った1人だけが書く(全員が書くと、1件で人数ぶんの書き込みになるため)。
  const claim = claimPost_(ref.postKey, studentId);
  if (claim === 'error') return false;
  if (claim === 'won' && USE_COURSE_STORE) {
    try {
      saveCoursePost_(ref.courseId, ref.postId, item.rec, Date.now(), false);
      rtdbPut_(['courseSeq/' + encodeURIComponent(ref.courseId)], Date.now()); // 授業の投稿が保存できたあとで、授業の時刻を変える
    } catch (e) {
      console.error('授業の投稿の保存に失敗: ' + e); // 個人宛ての保存と通知は、これまでどおり続ける
    }
  }
  if (claim === 'won') return sendToCourse_(studentId, item, ref);

  // 先に、ほかの人が送る役を取っていた。送られたかは、次の見回り(flushPendingShared_)で1回だけ確かめる。
  // ここで読むと、授業の全員が投稿ごとに何度も読むことになるため。
  // 送る役が止まっていた場合も、見回りで自分に送る。
  addPendingShared_(item, ref.postKey);
  return true;
}

// 授業の全員分を、1回でまとめて送る
function sendToCourse_(studentId, item, ref) {
  const members = listMembers_(ref.courseId);
  if (members.indexOf(studentId) < 0) members.push(studentId);

  // 自分の分は保存ずみ。ほかの人の分を保存し、書けた人だけを送り先にする
  const saved = saveAnnouncementsFor_(members.filter(function (m) { return m !== studentId; }), item.docId, item.rec);
  // 授業をオフにしている仲間は、保存はするが、送り先からは外す(設定は1回の通信でまとめて読む)
  const prefsById = getNotifyPrefsMany_(saved);
  const recipients = [studentId].concat(saved.filter(function (id) {
    return notifyAllowed_(prefsById[id] || NOTIFY_PREFS_DEFAULT, ref.courseId);
  }));

  const msg = buildMessage_(item);
  // 送り方は push.gs に任せる(FCM へ送る)
  const sent = sendPushToStudents_(recipients, msg.heading, msg.body, msg.url, msg.data);
  if (!sent.ok) return false; // 送れなかった。自分には、これまでどおり送る(記録は未送信のまま → ほかの人は2分後に自分で送る)

  try {
    markClaimSent_(ref.postKey, recipients);
  } catch (e) {
    console.error(e); // 送信は済んでいる。記録できなかっただけなので、true を返す
  }
  return true;
}

// ----- 送信中だった投稿の再確認 -----
function addPendingShared_(item, postKey) {
  const props = PropertiesService.getUserProperties();
  let list = [];
  try { list = JSON.parse(props.getProperty('sharePending') || '[]'); } catch (e) { list = []; }
  const msg = buildMessage_(item);
  list.push({ postKey: postKey, heading: msg.heading, body: msg.body, url: msg.url, data: msg.data, since: Date.now() });
  props.setProperty('sharePending', JSON.stringify(list.slice(-30)));
}

// checkNewAssignments の最初(新着を調べる前)に呼ぶ
function flushPendingShared_(studentId) {
  const props = PropertiesService.getUserProperties();
  const raw = props.getProperty('sharePending');
  if (!raw) return;
  let list;
  try { list = JSON.parse(raw); } catch (e) { props.deleteProperty('sharePending'); return; }

  const now = Date.now();
  const keep = [];
  const prefs = getNotifyPrefs_(studentId);
  list.forEach(function (p) {
    if (now - p.since > SHARE_PENDING_DROP_MS) return;
    // 待っている間に、この授業の通知をオフにしたら、送らない
    if (!notifyAllowed_(prefs, String(p.postKey).split('.')[0])) return;
    let selfSend = false;
    try {
      const c = readClaim_(p.postKey);
      if (!c) selfSend = true;
      else if (c.sentAtMs) selfSend = c.notified.indexOf(studentId) < 0; // 自分に届いていれば、何もしない
      else if (now - c.claimedAtMs > SHARE_CLAIM_STALE_MS || now - p.since > SHARE_PENDING_MAX_MS) selfSend = true;
      else keep.push(p); // まだ送信中
    } catch (e) {
      console.error(e);
      if (now - p.since > SHARE_PENDING_MAX_MS) selfSend = true; else keep.push(p);
    }
    if (selfSend) {
      try {
        sendPushToStudent_(studentId, p.heading, p.body, p.url, p.data);
      } catch (e) {
        console.error('待っていた通知の送信に失敗: ' + e);
        keep.push(p);
      }
    }
  });
  if (keep.length > 0) props.setProperty('sharePending', JSON.stringify(keep));
  else props.deleteProperty('sharePending');
}

// ----- 通知の設定(アプリの「通知設定」で、授業ごとにオフにしたもの) -----
// users/{生徒ID}.notifyPrefs.offCourses に、オフの授業IDが入る。未設定なら、すべてオン。
// 全体のオン/オフは、アプリが端末の購読で行う(GAS は見ない)。
const NOTIFY_PREFS_DEFAULT = {
  offCourses: [],
  remindAssignment: { on: true, daysBefore: 1 },
  remindUnread: { on: true, afterHours: 24 },
};

// Firestore の値(fields)から設定を取り出す。読めなければ、既定値(すべてオン)
function notifyPrefsFrom_(fields) {
  try {
    const m = fields && fields.notifyPrefs && fields.notifyPrefs.mapValue && fields.notifyPrefs.mapValue.fields;
    if (!m) return NOTIFY_PREFS_DEFAULT;
    const list = (m.offCourses && m.offCourses.arrayValue && m.offCourses.arrayValue.values) || [];
    const sub = function (k) { return (m[k] && m[k].mapValue && m[k].mapValue.fields) || {}; };
    const num = function (v) { return v ? Number(v.integerValue !== undefined ? v.integerValue : v.doubleValue) : NaN; };
    const a = sub('remindAssignment');
    const u = sub('remindUnread');
    const days = num(a.daysBefore);
    const hours = num(u.afterHours);
    return {
      offCourses: list.map(function (v) { return decodeCourseId_(v.stringValue); }).filter(Boolean),
      remindAssignment: {
        on: !(a.on && a.on.booleanValue === false),
        daysBefore: [1, 2, 3].indexOf(days) >= 0 ? days : 1,
      },
      remindUnread: {
        on: !(u.on && u.on.booleanValue === false),
        afterHours: [12, 24, 72].indexOf(hours) >= 0 ? hours : 24,
      },
    };
  } catch (e) {
    return NOTIFY_PREFS_DEFAULT;
  }
}

// 生徒1人の設定を読む(新しい投稿が見つかったときの、本人の分)
// 設定は滅多に変わらないので、CacheService に10分覚える(1分ごとの確認で、毎回 Firestore を読まないため)。
// 変更の反映は最大10分おくれる。読めなかったときは覚えない(既定値を10分続けない)。
const NOTIFY_PREFS_CACHE_SEC = 600;
function getNotifyPrefs_(studentId) {
  const cacheKey = 'prefs:' + studentId;
  try {
    const hit = CacheService.getScriptCache().get(cacheKey);
    if (hit) return JSON.parse(hit);
  } catch (e) { /* 覚えが壊れていれば、読み直す */ }
  try {
    const res = fsRequest_(fsDocUrl_('/users/' + encodeURIComponent(studentId)) + '?mask.fieldPaths=notifyPrefs', 'get');
    if (res.getResponseCode() !== 200) return NOTIFY_PREFS_DEFAULT;
    const prefs = notifyPrefsFrom_(JSON.parse(res.getContentText()).fields);
    try { CacheService.getScriptCache().put(cacheKey, JSON.stringify(prefs), NOTIFY_PREFS_CACHE_SEC); } catch (e) { /* 覚えられなくても続ける */ }
    return prefs;
  } catch (e) {
    console.error('通知設定の読み取りに失敗: ' + e);
    return NOTIFY_PREFS_DEFAULT;
  }
}

// 複数の生徒の設定を、batchGet で(最大100人ずつ)まとめて読む。生徒ID → 設定 の対応を返す。
// 読めなかった人は、対応に入らない(呼び出し側が NOTIFY_PREFS_DEFAULT として扱う)
function getNotifyPrefsMany_(ids) {
  const out = {};
  const unique = ids.filter(function (id, i) { return ids.indexOf(id) === i; });
  // まず覚えを見る(getNotifyPrefs_ と同じ鍵)。覚えにない人だけ Firestore から読む
  let known = {};
  try { known = CacheService.getScriptCache().getAll(unique.map(function (id) { return 'prefs:' + id; })); } catch (e) { known = {}; }
  const misses = [];
  unique.forEach(function (id) {
    const hit = known['prefs:' + id];
    if (hit) { try { out[id] = JSON.parse(hit); return; } catch (e) { /* 壊れていれば読み直す */ } }
    misses.push(id);
  });
  const fresh = {};
  const base = 'projects/' + FIRESTORE_PROJECT_ID + '/databases/(default)/documents';
  for (let i = 0; i < misses.length; i += 100) {
    const chunk = misses.slice(i, i + 100);
    try {
      const res = fsRequest_(
        'https://firestore.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID + '/databases/(default)/documents:batchGet',
        'POST',
        { documents: chunk.map(function (id) { return base + '/users/' + id; }), mask: { fieldPaths: ['notifyPrefs'] } }
      );
      if (res.getResponseCode() !== 200) throw new Error('batchGet ' + res.getResponseCode());
      JSON.parse(res.getContentText()).forEach(function (row) {
        if (!row.found) return;
        const id = row.found.name.split('/').pop();
        out[id] = notifyPrefsFrom_(row.found.fields);
        fresh[id] = out[id];
      });
    } catch (e) {
      console.error('通知設定のまとめ読み取りに失敗: ' + e);
    }
  }
  // 読めた分だけ覚える(読めなかった人は覚えない)
  const toPut = {};
  Object.keys(fresh).forEach(function (id) { toPut['prefs:' + id] = JSON.stringify(fresh[id]); });
  if (Object.keys(toPut).length) {
    try { CacheService.getScriptCache().putAll(toPut, NOTIFY_PREFS_CACHE_SEC); } catch (e) { /* 覚えられなくても続ける */ }
  }
  return out;
}

// この授業の通知を送ってよいか(この授業がオフでない)
function notifyAllowed_(prefs, courseId) {
  return !!prefs && prefs.offCourses.indexOf(courseId || '') < 0;
}

// 投稿のリンクから授業IDだけを取る。取れなければ null
function courseIdFromLink_(link) {
  const m = String(link || '').match(/\/c\/([^/?#]+)/);
  return m ? decodeCourseId_(m[1]) : null;
}
