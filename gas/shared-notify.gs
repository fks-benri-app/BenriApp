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
// 個人宛て(assigneeMode が INDIVIDUAL_STUDENTS)の投稿は、授業の投稿には書かず、対象の生徒の users/{ID}/announcements にだけ書き、通知も対象だけに送る(sendToTargets_)。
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
  const res = UrlFetchApp.fetch(url, opts);
  // 読み取りだけ数える(書き込み・削除は数えない)。数えられなくても、読み取りの結果には影響させない
  if (String(method).toLowerCase() === 'get' || url.indexOf(':runQuery') >= 0 || url.indexOf(':batchGet') >= 0) {
    try { countReads_(readCountOf_(url, res)); } catch (e) { console.error('読み取りの計測に失敗: ' + e); }
  }
  return res;
}

// Classroom の投稿リンクから、全員で同じになる鍵を作る。作れなければ null(これまでどおりの通知にする)
function parsePostLink_(link) {
  const m = String(link || '').match(/\/c\/([^/]+)\/(p|a|m|sa)\/([^/?#]+)/);
  if (!m) return null;
  const courseId = decodeCourseId_(m[1]); // 鍵には、数字の授業 ID を使う(アプリの投稿の鍵と同じ)
  return { courseId: courseId, postId: m[3], postKey: courseId + '.' + m[2] + '.' + m[3] };
}

// 授業 ID は、リンクでは base64 になっていることがある(数字の授業 ID に直す)。数字のままなら、そのまま
function decodeCourseId_(s) {
  return /^\d+$/.test(s) ? s : decodeClassroomId_(s);
}

// この授業のメンバーとして、自分を登録(初回だけ。登録ずみなら何もしない)
// この授業の名簿(courses/{授業ID}/members)と、生徒の所属(users/{生徒ID}/courses)を、1回のまとめ書きで記録する。
// 2つは同じ事実なので、必ず一緒に書く(片方だけ残らないように)。登録ずみなら何もしない。
// flag 名を変えてあるので、以前に片方だけ書かれた生徒も、1回やり直して揃う(補う)。
function ensureMember_(studentId, courseId, force) {
  const props = PropertiesService.getUserProperties();
  const flag = 'memberCourse2_' + courseId;
  if (!force && props.getProperty(flag) === '1') return; // force: 所属の記録が消えているとき(削除のあと)は、印を無視して書き直す
  const now = new Date().toISOString();
  const res = fsCommit_([
    joinWrite_('/courses/' + encodeURIComponent(courseId) + '/members/' + encodeURIComponent(studentId), now),
    joinWrite_('/users/' + encodeURIComponent(studentId) + '/courses/' + encodeURIComponent(courseId), now),
  ]);
  if (res.getResponseCode() >= 300) {
    console.error('所属の記録失敗(あとで再試行): ' + res.getContentText());
    return;
  }
  rtdbPut_(['members/' + encodeURIComponent(courseId) + '/' + encodeURIComponent(studentId)], true); // 会員の写し(RTDB)
  // 権限が付けられなかったとき(アカウントがまだ無い、直後の登録など)は、印を残して、次の確認でまた付ける
  try { syncCourseClaims_(studentId); } catch (e) { props.setProperty('claimsPending', '1'); console.error('権限の設定を後で再試行: ' + e); }
  markFcmDirty_(); // 新しく入った授業の購読を、次の確認で付ける
  props.setProperty(flag, '1');
}

// 権限(claims)が付けられなかった生徒の分を、確認のたびに付け直す(付いたら印を消す)
function retryClaims_(studentId) {
  const props = PropertiesService.getUserProperties();
  if (props.getProperty('claimsPending') !== '1') return;
  syncCourseClaims_(studentId); // 失敗したら投げる(印は残り、次の確認でまた試す)
  props.deleteProperty('claimsPending');
}

// 所属の授業を、本人の権限(カスタムクレーム courses)に書く。投稿の読み取りは、この一覧で判定する(ルールは exists を使わない)。
// アプリは取り直したトークンで反映される。生徒がまだ一度もログインしていないとアカウントが無く、失敗する(次回また試す)。
function syncCourseClaims_(studentId) {
  setReadLabel_('appOpenClaims');
  const courses = fsListDocs_('/users/' + encodeURIComponent(studentId) + '/courses').map(function (d) {
    return decodeURIComponent(d.name.split('/').pop());
  });
  const json = JSON.stringify({ courses: courses });
  if (json.length > 900) throw new Error('courses クレームが大きすぎます(上限 1000 バイト)');
  const res = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID + '/accounts:update', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + getServiceToken_('IDT_TOKEN', 'https://www.googleapis.com/auth/cloud-platform') },
    payload: JSON.stringify({ localId: studentId, customAttributes: json }),
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() >= 300) throw new Error('courses クレームの設定失敗: ' + res.getContentText());
}

// アカウントの削除(生徒本人が設定から呼ぶ)。アプリのデータ・通知の登録・認証を消し、この生徒の定期処理を止める。
// 学校のアカウントと Classroom は消さない。途中で失敗したら、もう一度呼べる(消すものが無ければ何もしない)。
function deleteAccountResponse_(p) {
  let res;
  try {
    res = deleteAccountForCaller_();
  } catch (e) {
    res = { error: String(e.message || e) };
  }
  return jsonpOut_(p.callback, res);
}

function deleteAccountForCaller_() {
  const info = parseStudentId_(Session.getActiveUser().getEmail());
  if (!info) throw new Error('学校のアカウントではありません');
  const id = info.studentId;
  const enc = encodeURIComponent(id);
  const base = '/users/' + enc;
  const docRoot = 'projects/' + FIRESTORE_PROJECT_ID + '/databases/(default)/documents';

  // 1. Firestore: 生徒の文書と、所属の授業の名簿。どちらも、無ければ何もしない
  const courses = fsListDocs_(base + '/courses').map(function (d) { return decodeURIComponent(d.name.split('/').pop()); });
  const writes = [];
  ['courses', 'fcmTokens', 'readState', 'announcements'].forEach(function (sub) {
    fsListDocs_(base + '/' + sub).forEach(function (d) { writes.push({ delete: d.name }); });
  });
  courses.forEach(function (c) {
    writes.push({ delete: docRoot + '/courses/' + encodeURIComponent(c) + '/members/' + enc });
  });
  writes.push({ delete: docRoot + '/users/' + enc });
  for (let i = 0; i < writes.length; i += 400) {
    const r = fsCommit_(writes.slice(i, i + 400));
    if (r.getResponseCode() >= 300) throw new Error('Firestore の削除に失敗: ' + r.getContentText());
  }

  // 2. Realtime Database: 既読・未読・通知の設定の写し・会員の写し
  rtdbPut_(['state/' + enc, 'unread/' + enc, 'prefs/' + enc], null);
  courses.forEach(function (c) { rtdbPut_(['members/' + encodeURIComponent(c) + '/' + enc], null); });

  // 3. 認証のアカウント(無ければ何もしない)
  const auth = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID + '/accounts:delete', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + getServiceToken_('IDT_TOKEN', 'https://www.googleapis.com/auth/cloud-platform') },
    payload: JSON.stringify({ localId: id }),
    muteHttpExceptions: true,
  });
  if (auth.getResponseCode() >= 300 && auth.getContentText().indexOf('USER_NOT_FOUND') < 0) {
    throw new Error('認証の削除に失敗: ' + auth.getContentText());
  }

  // 4. この生徒の定期処理(Gmail の確認)を止め、連携の情報を消す。最後にする(失敗したら、もう一度呼べるように)
  unlinkClassroomNotification();
  return { ok: true };
}

// 1回だけ実行する: 既存の生徒全員に、所属の授業のクレームを付ける(以前に登録ずみの生徒も含む)
function backfillCourseClaims() {
  const ids = {};
  const res = fsRequest_(
    'https://firestore.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID + '/databases/(default)/documents:runQuery',
    'POST',
    { structuredQuery: { from: [{ collectionId: 'courses', allDescendants: true }] } }
  );
  if (res.getResponseCode() !== 200) throw new Error('courses の読み取りに失敗: ' + res.getContentText());
  JSON.parse(res.getContentText()).forEach(function (row) {
    const m = row.document && row.document.name.match(/\/users\/([^/]+)\/courses\//);
    if (m) ids[decodeURIComponent(m[1])] = true;
  });
  Object.keys(ids).forEach(function (id) {
    try { syncCourseClaims_(id); } catch (e) { console.error(id + ': ' + e); }
  });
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
  // 所属の記録が1つも無いときは(削除のあとなど)、端末の印があっても全部書き直す。記録があるときは、印で書き直しを省く
  const force = fsListDocs_('/users/' + encodeURIComponent(info.studentId) + '/courses').length === 0;
  let token = '';
  let count = 0;
  do {
    const opts = { courseStates: ['ACTIVE'], pageSize: 100 };
    if (token) opts.pageToken = token;
    const res = Classroom.Courses.list(opts);
    (res.courses || []).forEach(function (c) {
      try { ensureMember_(info.studentId, c.id, force); count++; } catch (e) { console.error(e); }
    });
    token = res.nextPageToken || '';
  } while (token);
  // 権限(カスタムクレーム courses)を、開くたびに所属に合わせる。失われていても、次に開けば直る
  try { syncCourseClaims_(info.studentId); } catch (e) { console.error('権限の同期に失敗: ' + e); }
  // 氏名も、アプリを開いたときに保存する(確認の定期処理が、まだ動いていない・権限が足りないときでも、設定の名前が入るように)
  const userProps = PropertiesService.getUserProperties();
  if (userProps.getProperty('nameSaved') !== 'true') {
    try { saveDisplayName_(info.studentId); userProps.setProperty('nameSaved', 'true'); } catch (e) { console.error('氏名の保存に失敗: ' + e); }
  }
  // アプリを開いたときは、端末の登録が新しくなっているかもしれないので、1日1回まで購読を合わせ直す
  if (Date.now() - Number(PropertiesService.getUserProperties().getProperty('fcmSyncAt') || 0) > FCM_SYNC_INTERVAL_MS) markFcmDirty_();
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

// この授業の会員。RTDB の members に写したもの(backfillRtdbMirror と ensureMember_ が書く)
function listMembersRemote_(courseId) {
  return Object.keys(rtdbGet_('members/' + encodeURIComponent(courseId)) || {});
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
    savedAtMs: f.savedAtMs ? Number(f.savedAtMs.integerValue) : 0, // 送る役が授業の投稿を保存できた時刻(A-2 の印)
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
// opts.personal: 個人宛ての投稿として書く(audienceMode の印を付ける。アプリは、この印のある文書だけを個人宛てとして読む)。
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
      icon: iconOfAttachments_(rec.attachments),
      postTitle: str(rec.postTitle),
      deleted: { booleanValue: !!rec.deleted },
      ...due,
      ...(opts.personal ? { audienceMode: str('INDIVIDUAL_STUDENTS') } : {}),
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

// Realtime Database の値を書く(paths は \"courseSeq/授業ID\" のような、書く場所の一覧)。失敗しても保存は済んでいるので続ける。
// 401 のときは rtdbRequest_ が取り直して再試行する
function rtdbPut_(paths, value) {
  if (paths.length === 0) return;
  paths.forEach(function (p) {
    try {
      const res = rtdbRequest_('put', p, value);
      if (res.getResponseCode() >= 300) throw new Error(res.getContentText());
    } catch (e) {
      console.error('最後の時刻の保存に失敗(' + p + '): ' + e); // アプリは保険の時間で読み直す
    }
  });
}

// 通知の文面(notifyFresh_ と同じ)
function buildMessage_(item) {
  const info = item.info;
  return {
    heading: info.courseName || info.category, // タイトルは授業名だけ
    body: info.postTitle || info.rawBody || info.title, // 課題・資料は投稿タイトル、お知らせは本文の全文(メールの1行だけでは途中で切れる)
    url: APP_URL + '?open=' + encodeURIComponent(item.docId),
    data: {
      docId: item.docId,
      category: info.category,
      courseName: info.courseName,
      title: info.title,
    },
  };
}

// この実行で、授業の投稿の保存に失敗したか。失敗したメールは、ラベルを付けず、次の確認で読み直す
var saveFailed_ = false;

// 新着1件の通知を、授業の中で共有する。
// true を返したら、この投稿の通知は済んだ(自分で送らなくてよい)。false なら、これまでどおり自分に送る。
function notifyShared_(studentId, item) {
  setReadLabel_('notifyShared');
  const ref = parsePostLink_(item.info.link);
  if (!ref || item.docId !== ref.postKey || !item.rec) {
    recordNotSaved_(item.info.link || item.docId, studentId, '投稿のリンクが読めない(通知だけで、アプリには保存していません)');
    return false;
  }

  // 個人宛ての投稿は、対象の生徒だけが扱う。対象でない生徒の端末では、何もしない(通知も、あとの見回りの自分宛ての通知もしない)
  if (isPersonalPost_(item.rec)) {
    let mine = false;
    try {
      mine = resolveTargetStudents_(item.rec).indexOf(studentId) >= 0;
    } catch (e) {
      console.error('個人宛ての対象の確認に失敗(この端末では送らない): ' + e);
      return true;
    }
    if (!mine) return true;
  }

  // 授業単位の投稿は、送る役を取った1人だけが書く(全員が書くと、1件で人数ぶんの書き込みになるため)。
  const claim = claimPost_(ref.postKey, studentId);
  if (claim === 'error') {
    recordNotSaved_(ref.postKey, studentId, '送る役の取得に失敗(通知だけで、アプリには保存していません)');
    return false;
  }
  if (claim === 'won' && isPersonalPost_(item.rec)) {
    // 個人宛ては、授業の投稿に書かず、対象の生徒だけに書いて送る
    try {
      return sendToTargets_(studentId, item, ref);
    } catch (e) {
      console.error('個人宛ての送信に失敗: ' + e);
      return false; // 自分には、これまでどおり送る(ほかの対象は、自分の見回りで受け取る)
    }
  }
  if (claim === 'won' && USE_COURSE_STORE) {
    try {
      saveCoursePost_(ref.courseId, ref.postId, item.rec, Date.now(), false);
      rtdbPut_(['courseSeq/' + encodeURIComponent(ref.courseId)], Date.now()); // 授業の投稿が保存できたあとで、授業の時刻を変える
      markSaved_(ref.postKey); // 保存できたという印。見回りの生徒は、この印を見て、保存を引き継がない
    } catch (e) {
      saveFailed_ = true; // 保存できていない。ラベルと「前回の確認」を進めず、次の確認で読み直す
      recordSaveFailure_(ref.postKey, studentId, e); // 管理者へ知らせるために記録する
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

// 個人宛ての投稿かどうか(先生が一部の生徒だけに出した投稿)
function isPersonalPost_(rec) {
  return !!(rec && rec.audience && rec.audience.mode === 'INDIVIDUAL_STUDENTS');
}

// 自分の Classroom ユーザーIDと生徒IDの対応を、classroomUsers に登録する(初回だけ)。
// 個人宛ての投稿の送り先(Classroom ユーザーID)を、生徒IDに直すために使う。
function registerClassroomUser_(studentId) {
  const props = PropertiesService.getUserProperties();
  if (props.getProperty('classroomUserSaved') === '1') return;
  const me = Classroom.UserProfiles.get('me');
  if (!me || !me.id) throw new Error('Classroom ユーザーIDが取れませんでした');
  const res = fsRequest_(fsDocUrl_('/classroomUsers/' + encodeURIComponent(me.id)), 'patch', {
    fields: { studentId: { stringValue: studentId } },
  });
  if (res.getResponseCode() >= 300) throw new Error('対応表の保存に失敗: ' + res.getContentText());
  props.setProperty('classroomUserSaved', '1');
}

// Classroom ユーザーID → 生徒ID。対応表(classroomUsers)に無ければ null。結果は30分覚える
function studentIdForClassroomUser_(classroomUserId) {
  const cacheKey = 'classroomUser:' + classroomUserId;
  try {
    const hit = CacheService.getScriptCache().get(cacheKey);
    if (hit) return hit === '-' ? null : hit;
  } catch (e) { /* 覚えが壊れていれば、読み直す */ }
  let sid = null;
  const res = fsRequest_(fsDocUrl_('/classroomUsers/' + encodeURIComponent(classroomUserId)), 'get');
  if (res.getResponseCode() === 200) {
    const f = JSON.parse(res.getContentText()).fields || {};
    sid = (f.studentId && f.studentId.stringValue) || null;
  } else if (res.getResponseCode() !== 404) {
    console.error('対応表の読み取りに失敗: ' + res.getResponseCode() + ' ' + res.getContentText());
    return null; // 読めなかったときは覚えない(次に読み直す)
  }
  try { CacheService.getScriptCache().put(cacheKey, sid || '-', MEMBERS_CACHE_SEC); } catch (e) { /* 覚えられなくても続ける */ }
  return sid;
}

// 個人宛ての投稿の送り先(生徒ID)。対応表で引けた生徒だけを返す(引けない生徒には書かない・送らない)
function resolveTargetStudents_(rec) {
  const classroomIds = (rec.audience && rec.audience.studentIds) || [];
  const out = [];
  classroomIds.forEach(function (cid) {
    const sid = studentIdForClassroomUser_(cid);
    if (sid) {
      if (out.indexOf(sid) < 0) out.push(sid);
    } else {
      console.error('対応表に無い Classroom ユーザーID(この生徒には届きません): ' + cid);
    }
  });
  return out;
}

// 個人宛ての投稿を、対象の生徒だけに書いて送る(授業の投稿・授業の全員には出さない)
function sendToTargets_(studentId, item, ref) {
  let targets = resolveTargetStudents_(item.rec);
  if (targets.length === 0) targets = [studentId]; // 対応表で引けなかったときの保険。メールが届いた本人は対象の1人
  const saved = saveAnnouncementsFor_(targets, ref.postKey, item.rec, { personal: true });
  if (saved.length === 0) throw new Error('個人宛てのお知らせを保存できませんでした');
  markSaved_(ref.postKey); // 保存できたという印(見回りの生徒が、保存を引き継がないように)

  // 通知は、授業をオフにしていない対象だけに送る
  const others = targets.filter(function (m) { return m !== studentId; });
  const prefsById = getNotifyPrefsMany_(others);
  const recipients = [studentId].concat(others.filter(function (id) {
    return notifyAllowed_(prefsById[id] || NOTIFY_PREFS_DEFAULT, ref.courseId);
  }));

  const msg = buildMessage_(item);
  const sent = sendPushToStudents_(recipients, msg.heading, msg.body, msg.url, msg.data);
  if (!sent.ok) return false; // 送れなかった。自分には、これまでどおり送る(記録は未送信のまま → 対象のほかの人は後で自分で送る)

  try {
    markClaimSent_(ref.postKey, recipients);
  } catch (e) {
    console.error(e); // 送信は済んでいる。記録できなかっただけなので、true を返す
  }
  return true;
}

// 授業の全員分を、1回でまとめて送る
function sendToCourse_(studentId, item, ref) {
  const members = listMembers_(ref.courseId);
  if (members.indexOf(studentId) < 0) members.push(studentId);

  // 授業をオフにしている仲間は送り先から外す(設定は1回の通信でまとめて読む)。仲間のお知らせは、仲間の端末の確認で書く
  const others = members.filter(function (m) { return m !== studentId; });
  const prefsById = getNotifyPrefsMany_(others);
  const recipients = [studentId].concat(others.filter(function (id) {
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
  list.push({ postKey: postKey, msgId: item.msgId || null, heading: msg.heading, body: msg.body, url: msg.url, data: msg.data, since: Date.now() });
  props.setProperty('sharePending', JSON.stringify(list.slice(-30)));
}

// checkNewAssignments の最初(新着を調べる前)に呼ぶ
// 送る役が授業の投稿を保存できたという印を、投稿の記録(posts/{投稿の鍵})に書く(A-2)。
// 読み取りは増えない(見回りは、すでに投稿の記録を読んでいる)。書き込みは投稿1件につき1回。
function markSaved_(postKey) {
  const res = fsRequest_(fsDocUrl_('/posts/' + encodeURIComponent(postKey)) + '?updateMask.fieldPaths=savedAtMs', 'patch', {
    fields: { savedAtMs: { integerValue: String(Date.now()) } },
  });
  if (res.getResponseCode() >= 300) {
    console.error('保存の印を書けませんでした: ' + res.getResponseCode());
    recordSaveFailure_(postKey, '保存の印', res.getResponseCode() + ' ' + res.getContentText());
  }
}

// 保存を引き継ぐ。送る役が保存できないまま止まったとき、見回りの生徒の1人だけが行う。
// 「保存の札」(posts/{投稿の鍵}_save)を先に作れた人だけが保存する(ほかの人は 409 で何もしない)。
function takeOverSave_(p, studentId) {
  if (!p.msgId) return; // メールの番号が無い古い待ち分は、引き継げない
  const lockId = p.postKey + '_save';
  const lock = fsRequest_(fsDocUrl_('/posts') + '?documentId=' + encodeURIComponent(lockId), 'post', {
    fields: {
      by: { stringValue: studentId },
      at: { integerValue: String(Date.now()) },
      expireAt: { timestampValue: new Date(Date.now() + SHARE_RECORD_TTL_DAYS * 24 * 3600 * 1000).toISOString() },
    },
  });
  if (lock.getResponseCode() >= 300) return; // ほかの人が引き継ぎ中、または引き継ぎ済み
  try {
    const msg = GmailApp.getMessageById(p.msgId);
    const info = parseClassroomEmail_(msg);
    const ref = parsePostLink_(info.link);
    if (!ref || ref.postKey !== p.postKey) throw new Error('リンクが投稿の鍵と一致しません');
    const rec = Object.assign({}, info, { teacher: info.teacher || parseSenderName_(msg.getFrom()), receivedAt: msg.getDate() });
    if (isPersonalPost_(rec)) {
      // 個人宛ては授業の投稿に書かず、対象の生徒だけに書く
      let targets = resolveTargetStudents_(rec);
      if (targets.length === 0) targets = [studentId];
      if (saveAnnouncementsFor_(targets, ref.postKey, rec, { personal: true }).length === 0) throw new Error('個人宛てのお知らせを保存できませんでした');
    } else {
      saveCoursePost_(ref.courseId, ref.postId, rec, Date.now(), false);
      rtdbPut_(['courseSeq/' + encodeURIComponent(ref.courseId)], Date.now());
    }
    markSaved_(p.postKey);
    console.log('保存を引き継ぎました: ' + p.postKey);
  } catch (e) {
    // 失敗したら札を外して、次の見回りで別の人が引き継げるようにする
    fsRequest_(fsDocUrl_('/posts/' + encodeURIComponent(lockId)), 'delete');
    recordSaveFailure_(p.postKey, studentId, '引き継ぎ: ' + e);
  }
}

// 保存しないまま自分に通知する経路の記録。投稿の記録(posts)は作らない(作ると、ほかの生徒の送る役が取れなくなる)
function recordNotSaved_(postKey, studentId, error) {
  const id = Date.now() + '_' + Utilities.getUuid().slice(0, 8);
  rtdbPut_(['ops/saveFailures/' + id], { at: Date.now(), postKey: String(postKey), by: String(studentId), error: error });
}

// 保存できなかったことを、Realtime Database(管理用・クライアントは読めない)に残す。毎朝 reportSaveFailures が知らせる
// 投稿の記録(posts/{投稿の鍵})の saveError にも残す(RTDB への書き込みは握りつぶされるため。Firestore の画面で直接見られる)
function recordSaveFailure_(postKey, studentId, error) {
  const id = Date.now() + '_' + Utilities.getUuid().slice(0, 8);
  const text = String(error).slice(0, 300);
  rtdbPut_(['ops/saveFailures/' + id], { at: Date.now(), postKey: String(postKey), by: String(studentId), error: text });
  try {
    fsRequest_(fsDocUrl_('/posts/' + encodeURIComponent(postKey)) + '?updateMask.fieldPaths=saveError', 'patch', {
      fields: { saveError: { stringValue: studentId + ': ' + text } },
    });
  } catch (e) { console.error('saveError を書けませんでした: ' + e); }
}

// 毎朝、前日までの保存の失敗を、管理者(スクリプトプロパティ ADMIN_EMAIL)にまとめて知らせる。失敗が無い日も、「無し」と知らせる。知らせたものは消す
function reportSaveFailures() {
  setReadLabel_('reportSaveFailures');
  const all = rtdbGet_('ops/saveFailures') || {};
  const ids = Object.keys(all);
  const to = PropertiesService.getScriptProperties().getProperty('ADMIN_EMAIL');
  if (ids.length === 0) {
    if (to) MailApp.sendEmail(to, '[BenriApp] 保存の失敗はありません', '前日までに、授業の投稿の保存の失敗はありませんでした。');
    return;
  }
  const lines = ids.map(function (id) {
    const r = all[id];
    return new Date(r.at).toISOString() + '  ' + r.postKey + '  (' + r.by + ')  ' + r.error;
  });
  const body = '授業の投稿の保存に失敗したものが ' + ids.length + ' 件あります。\n\n' + lines.join('\n') +
    '\n\n保存の印(savedAtMs)が無い投稿は、見回りの生徒が引き継ぎます。引き継げなかったものは、ここに残ります。';
  if (to) MailApp.sendEmail(to, '[BenriApp] 保存の失敗 ' + ids.length + '件', body);
  else console.error(body);
  ids.forEach(function (id) { rtdbRequest_('delete', 'ops/saveFailures/' + id); });
}

// 報告の関数を、毎朝7時に動かす trigger を作る(一度だけ手で実行する。作り直しても重複しない)
function setupReportTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'reportSaveFailures') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('reportSaveFailures').timeBased().everyDays(1).atHour(7).create();
}

function flushPendingShared_(studentId) {
  setReadLabel_('flushPendingShared');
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
      // 送る役が保存できなかった投稿は、通知を送れたあとでも、見回りの生徒が保存を引き継ぐ(保存の印が無いときだけ)
      if (c && !c.savedAtMs && now - c.claimedAtMs > SHARE_CLAIM_STALE_MS) takeOverSave_(p, studentId);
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
  remindClass: { on: true },
  remindClassOff: [],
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
    const c = sub('remindClass');
    const off = (m.remindClassOff && m.remindClassOff.arrayValue && m.remindClassOff.arrayValue.values) || [];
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
      remindClass: { on: !(c.on && c.on.booleanValue === false) },
      remindClassOff: off.map(function (v) { return v.stringValue; }).filter(function (x) { return typeof x === 'string'; }),
    };
  } catch (e) {
    return NOTIFY_PREFS_DEFAULT;
  }
}

// 生徒1人の設定を読む(新しい投稿が見つかったときの、本人の分)
// 設定は滅多に変わらないので、CacheService に10分覚える(1分ごとの確認で、毎回 Firestore を読まないため)。
// 変更の反映は最大10分おくれる。読めなかったときは覚えない(既定値を10分続けない)。
function getNotifyPrefs_(studentId) {
  return prefsFromMirror_(rtdbGet_('prefs/' + encodeURIComponent(studentId)));
}

// 複数の生徒の設定を、batchGet で(最大100人ずつ)まとめて読む。生徒ID → 設定 の対応を返す。
// 読めなかった人は、対応に入らない(呼び出し側が NOTIFY_PREFS_DEFAULT として扱う)
// 複数の生徒の設定を、RTDB の prefs を1回で読んで取り出す(読めなければ例外。設定が分からないときは送らない)
function getNotifyPrefsMany_(ids) {
  const all = rtdbGet_('prefs') || {};
  const out = {};
  ids.forEach(function (id) { out[id] = prefsFromMirror_(all[id]); });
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
