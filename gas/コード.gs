// ==================================================
// 1. グローバル変数・設定
// ==================================================
const LABEL_NAME = 'ClassroomNotified';
const APP_URL = 'https://fks-benri-app.github.io/BenriApp/';
// 通知のアイコン(Chrome・Android で表示される。iPhone の Safari は、ホーム画面アプリのアイコンになる)
const NOTIFY_ICON_URL = 'https://fks-benri-app.github.io/BenriApp/icon-192.png';
// 学校のメールのドメイン(生徒の Google アカウント)。ここだけ直せば、GAS 内の判定がそろう
const SCHOOL_EMAIL_DOMAIN = 'g.nagano-c.ed.jp';
const EMAIL_PATTERN = new RegExp('^fks(\\d{3})(\\d)(\\d{2})@' + SCHOOL_EMAIL_DOMAIN.replace(/\./g, '\\.') + '$');

const QUIET_START_HOUR = 23;       // 通知停止時間
const QUIET_END_HOUR = 6;          // 通知開始時間
const OVERLAP_MS = 5 * 60 * 1000;  // 取りこぼし防止に前回より5分前から探す
const MAX_THREADS = 20;
const IMPORT_THREADS = 50;       // さかのぼって保存する投稿(メールの束)の数
const IMPORT_EPOCH = '20261204'; // これと違う生徒は、1回だけ、さかのぼって保存する。もう一度やりたいときは、この値を変える
const BATCH_THRESHOLD = 5;         // 新着がこの件数以上なら1通にまとめる


// ==================================================
// 2. Webアプリ・初期設定・認証
// ==================================================

// Webアプリ表示
function doGet(e) {
  if (e && e.parameter && e.parameter.fileId) return materialResponse_(e.parameter); // 資料の取得(material-cache.gs)
  if (e && e.parameter && e.parameter.action === 'courses') return coursesResponse_(e.parameter); // 在籍の授業の記録(shared-notify.gs)
  if (e && e.parameter && e.parameter.action === 'deleteAccount') return deleteAccountResponse_(e.parameter); // アカウントの削除(shared-notify.gs)
  if (e && e.parameter && e.parameter.action === 'timetable') return timetableResponse_(e.parameter); // 時間割のシートの表(timetable-sheet.gs)
  if (e && e.parameter && e.parameter.action === 'timetableMany') return timetableManyResponse_(e.parameter); // 複数の表を一度に(timetable-sheet.gs)
  if (e && e.parameter && e.parameter.action === 'vote') return voteResponse_(e.parameter); // 臨時版の投票(timetable-vote.gs)
  if (e && e.parameter && e.parameter.action === 'propose') return proposeResponse_(e.parameter);
  if (e && e.parameter && e.parameter.action === 'initBase') return initBaseResponse_(e.parameter); // 決定版の空の表に初めて書く(timetable-sheet.gs)
  DriveApp.getRootFolder(); // 資料の読み取り権限(drive.readonly)を、この画面で許可してもらう
  const props = PropertiesService.getUserProperties();
  const isAlreadySet = props.getProperty('isSetup') === 'true';
  const studentId = props.getProperty('studentId') || '';
  const schoolEmail = Session.getEffectiveUser().getEmail();

  const template = HtmlService.createTemplateFromFile('index');
  template.isAlreadySet = isAlreadySet;
  template.studentId = studentId;
  template.schoolEmail = schoolEmail;
  return template.evaluate()
    .setTitle('BenriApp連携')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// 初回セットアップ
function setupClassroomNotification() {
  const email = getVerifiedEmail_();
  const studentInfo = parseStudentId_(email);
  if (!studentInfo) {
    throw new Error('メールアドレスの形式が想定と異なります: ' + email);
  }

  const anyClassroomEmail = GmailApp.search('from:(classroom.google.com)', 0, 1);
  if (anyClassroomEmail.length === 0) {
    throw new Error(
      'Classroomのメール通知がオフの可能性があります。' +
      'Classroomの設定で通知をオンにしてから、もう一度お試しください。'
    );
  }

  let label = GmailApp.getUserLabelByName(LABEL_NAME);
  if (!label) label = GmailApp.createLabel(LABEL_NAME);

  const existingThreads = GmailApp.search('from:(classroom.google.com) newer_than:1d', 0, 50);
  if (existingThreads.length > 0) addLabelInBatches_(label, existingThreads);

  const props = PropertiesService.getUserProperties();
  saveSchoolEmail_(studentInfo.studentId, email);
  props.setProperty('studentId', studentInfo.studentId);
  props.setProperty('isSetup', 'true');

  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'checkNewAssignments') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkNewAssignments').timeBased().everyMinutes(1).create();

  return { message: '連携が完了しました!', studentId: studentInfo.studentId };
}

// 連携解除
function unlinkClassroomNotification() {
  const props = PropertiesService.getUserProperties();
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'checkNewAssignments') ScriptApp.deleteTrigger(t);
  });
  props.deleteAllProperties(); // 会員の印・同期の時刻も消す(残すと、次の連携で所属が書き直されず、投稿が読めない・名前が保存されない)
  return { message: '連携を解除しました' };
}

// 実行ユーザーのメールアドレス検証
function getVerifiedEmail_() {
  const active = Session.getActiveUser().getEmail();
  const effective = Session.getEffectiveUser().getEmail();
  if (!active || active !== effective) {
    throw new Error('この画面は、アクセスしているユーザーとして実行する設定でのみ使えます');
  }
  return effective;
}

// メールアドレスからstudentIdを導出（旧機能）
function parseStudentId_(email) {
  const match = email.match(EMAIL_PATTERN);
  if (!match) return null;
  const [, gradeCode, classNumber, seatNumber] = match;
  return {
    gradeCode,
    classNumber: Number(classNumber),
    seatNumber: Number(seatNumber),
    studentId: `${gradeCode}${classNumber}${String(seatNumber).padStart(2, '0')}`
  };
}

// トリガー間隔の設定（現時点では1分ごと）
function setCheckInterval1Min() {
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'checkNewAssignments') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkNewAssignments').timeBased().everyMinutes(1).create();
}


// ==================================================
// 3. Gmail・Classroom連携（データ解析・取得・定期監視）
// ==================================================

// 定期監視(トリガーから呼ばれるメイン処理)
// 取りこぼした投稿を、1回だけ、さかのぼって授業に保存する(通知はしない。ラベルや未読の印も変えない)。
// 全員が同じ分に始めないよう、確認のたびに一部の生徒だけが始める。保存した投稿は RTDB の savedPosts に印を付け、ほかの生徒は飛ばす(書き込みを、投稿の数に抑えるため)。
function importRecentPosts_(studentId, props) {
  if (props.getProperty('importedEpoch') === IMPORT_EPOCH) return;
  if (Math.random() > 0.1) return;
  const saved = rtdbGet_('savedPosts') || {};
  const threads = GmailApp.search('from:(classroom.google.com)', 0, IMPORT_THREADS);
  let ok = true;
  threads.forEach(function (thread) {
    thread.getMessages().forEach(function (message) {
      const info = parseClassroomEmail_(message);
      const ref = parsePostLink_(info.link);
      if (info.fetchFailed) { ok = false; return; } // 本文が取れない投稿は、次の確認で読み直す(今は保存しない)
      if (!ref || info.deleted) return;
      if (isPersonalPost_(info)) return; // 個人宛ては授業の投稿に保存しない(対象の生徒だけに書く。notifyShared_ が行う)
      const key = ref.postKey.replace(/[.$#\[\]\/]/g, '_'); // RTDB のキーに使えない文字を避ける
      if (saved[key]) return;
      try {
        ensureMember_(studentId, ref.courseId);
        const rec = Object.assign({}, info, {
          teacher: info.teacher || parseSenderName_(message.getFrom()),
          receivedAt: message.getDate(),
        });
        saveCoursePost_(ref.courseId, ref.postId, rec, Date.now(), false);
        saved[key] = true;
        rtdbPut_(['savedPosts/' + key], true);
      } catch (e) {
        ok = false;
        console.error('さかのぼりの保存に失敗(' + ref.postKey + '): ' + e);
      }
    });
  });
  if (ok) props.setProperty('importedEpoch', IMPORT_EPOCH); // 失敗があれば、次の確認でやり直す
}

function checkNewAssignments() {
  setReadLabel_('checkNewAssignments');
  if (isQuietHour_()) return;

  const props = PropertiesService.getUserProperties();
  const studentId = props.getProperty('studentId');
  if (!studentId) return;

  // 学校のアドレスを一度だけ保存
  if (props.getProperty('schoolEmailSaved') !== 'true') {
    try {
      saveSchoolEmail_(studentId, Session.getEffectiveUser().getEmail());
      props.setProperty('schoolEmailSaved', 'true');
    } catch (e) {
      console.error(e);
    }
  }

  // 通知用のキーを一度だけ保存
  if (props.getProperty('pushKeySaved') !== 'true') {
    try {
      savePushKey_(studentId);
      props.setProperty('pushKeySaved', 'true');
    } catch (e) {
      console.error(e);
    }
  }

  // 在籍の授業を、メンバーとして記録する(失敗しても、メールの見回りは続ける)
  try { syncCourses_(studentId); } catch (e) { console.error('授業の同期に失敗: ' + e); }
  try { retryClaims_(studentId); } catch (e) { console.error('権限の再試行に失敗: ' + e); }
  // 自分の Classroom ユーザーIDと生徒IDの対応を登録する(個人宛ての投稿の送り先を決めるため)
  try { registerClassroomUser_(studentId); } catch (e) { console.error('Classroom ユーザーIDの登録に失敗: ' + e); }
  try { importRecentPosts_(studentId, props); } catch (e) { console.error('さかのぼりの保存に失敗: ' + e); }
  // 他の人が送信中だった投稿を、もう一度確認する(送られていなければ、自分で送る)
  try { flushPendingShared_(studentId); } catch (e) { console.error(e); }
  if (props.getProperty('nameSaved') !== 'true') {
    try {
      saveDisplayName_(studentId);
      props.setProperty('nameSaved', 'true');
    } catch (e) {
      console.error('氏名の保存に失敗: ' + e);
    }
  }
  const startedAt = Date.now();
  const label = GmailApp.getUserLabelByName(LABEL_NAME) || GmailApp.createLabel(LABEL_NAME);

  const lastChecked = Number(props.getProperty('lastCheckedMs') || 0);
  const timeQuery = lastChecked
    ? `after:${Math.floor((lastChecked - OVERLAP_MS) / 1000)}`
    : 'newer_than:1d';
  const query = `from:(classroom.google.com) -label:${LABEL_NAME} ${timeQuery}`;
  const threads = GmailApp.search(query, 0, MAX_THREADS);

  const fresh = [];
  let fetchBlocked = false;
  threads.forEach(thread => {
    thread.getMessages().forEach(message => {
      const info = parseClassroomEmail_(message);
      if (info.fetchFailed) { fetchBlocked = true; return; } // 本文が取れない投稿は、保存も送信もしない(ほかの生徒の確認で送られる)
      // 授業の中で共有できる投稿は、全員で同じ鍵(postKey)を保存先のIDにする。共有できなければ、これまでどおりメールのID
      const ref = parsePostLink_(info.link);
      const docId = ref ? ref.postKey : message.getId();
      const rec = Object.assign({}, info, {
        teacher: info.teacher || parseSenderName_(message.getFrom()),
        receivedAt: message.getDate(),
      });
      // お知らせ本体は授業ごとに1回だけ書く(生徒ごとには書かない)。自分の未読の印だけ、Realtime Database に置く
      if (ref) {
        try { ensureMember_(studentId, ref.courseId); } catch (e) { console.error(e); }
        markUnread_(studentId, ref.postKey, message.getDate(), info);
      }
      if (!info.deleted) fresh.push({ info, docId, rec, msgId: message.getId() });
    });
  });

  // 保存と送信が済んだものだけ、ラベルと「前回の確認」を進める。失敗したら次の確認で同じメールを読み直す
  saveFailed_ = false;
  let notifyOk = !fetchBlocked;
  try {
    if (!fetchBlocked) notifyFresh_(studentId, fresh);
  } catch (e) {
    notifyOk = false;
    console.error('通知の送信に失敗: ' + e);
  }
  if (notifyOk && !saveFailed_) {
    if (threads.length > 0) addLabelInBatches_(label, threads);
    if (threads.length < MAX_THREADS) props.setProperty('lastCheckedMs', String(startedAt));
  } else {
    console.error('保存できなかったので、ラベルと前回の確認を進めません(次の確認で読み直します)');
  }

  // 端末のトピック購読を、所属授業に合わせる(1時間に1回。USE_FCM が false の間は何もしない)
  try {
    fcmSyncStudent_(studentId);
  } catch (e) {
    console.error('FCM購読の同期に失敗: ' + e);
  }

  Logger.log(`確認: ${Date.now() - startedAt}ms / 新着${fresh.length}件 / 対象スレッド${threads.length}件`);
}

// 過去の通知を一括インポート
function importPastAnnouncements(limit, days) {
  limit = limit || 100;
  days = days || 90;

  const studentId = PropertiesService.getUserProperties().getProperty('studentId');
  if (!studentId) throw new Error('先に連携(setupClassroomNotification)を完了してください');

  const threads = GmailApp.search('from:(classroom.google.com) newer_than:' + days + 'd', 0, 100);
  const messages = [];
  threads.forEach((t) => t.getMessages().forEach((m) => messages.push(m)));
  messages.sort((a, b) => b.getDate() - a.getDate());

  const started = Date.now();
  let saved = 0;
  let failed = 0;
  const targets = messages.slice(0, limit);

  for (let i = 0; i < targets.length; i++) {
    if (Date.now() - started > 5 * 60 * 1000) break;
    const m = targets[i];
    try {
      const info = parseClassroomEmail_(m);
      const ref = parsePostLink_(info.link);
      if (ref) markUnread_(studentId, ref.postKey, m.getDate(), info);
      saved++;
    } catch (e) {
      failed++;
      console.error('取り込み失敗: ' + m.getSubject() + ' / ' + e);
    }
  }

  const result = { found: messages.length, tried: Math.min(targets.length, saved + failed), saved: saved, failed: failed };
  Logger.log(JSON.stringify(result));
  return result;
}

// Classroom通知メールの解析
function parseClassroomEmail_(message) {
  const htmlBody = message.getBody();
  const lines = message.getPlainBody()
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.length > 0 && !/https?:\/\//.test(l) && !/さん（Classroom）|^日時:/.test(l));

  const categoryIndex = lines.findIndex(l => /^(新しい課題|新しい資料|新しいお知らせ)$/.test(l));
  const category = categoryIndex >= 0 ? lines[categoryIndex] : '通知';
  const courseName = categoryIndex > 0 ? lines[categoryIndex - 1] : '';
  const title = (categoryIndex >= 0 && lines[categoryIndex + 1]) ? lines[categoryIndex + 1] : message.getSubject();

  const detailIndex = lines.findIndex(l => l === '詳細を表示');
  const descStart = categoryIndex + 2;
  const descEnd = detailIndex >= 0 ? detailIndex : lines.length;
  const descLines = lines.slice(descStart, descEnd);

  let dueDate = null;
  const bodyLines = descLines.filter(l => {
    const m = l.match(/^期限\s*(.+)$/);
    if (m) { dueDate = m[1].trim(); return false; }
    return true;
  });
  const description = bodyLines.join(' ');
  const truncatedDescription = description.length > 120
    ? description.slice(0, 120) + '…'
    : description;

  const link = extractClassroomLink_(htmlBody, message.getPlainBody());
  const teacherMatch = message.getPlainBody().match(/】\s*(.+?)\s*さん/);
  const teacher = teacherMatch ? teacherMatch[1].trim() : '';
  const post = fetchPost_(link);
  return {
    category, courseName, title, description: truncatedDescription,
    body: description.slice(0, 3000), dueDate, link,
    attachments: post.attachments, rawBody: post.rawBody, postTitle: post.postTitle, deleted: post.deleted,
    audience: post.audience, fetchFailed: !!post.failed
  };
}

// ClassroomのAPIから投稿詳細を取得
function fetchPost_(link) {
  const empty = { attachments: [], rawBody: '', postTitle: '', deleted: false, audience: null };
  try {
    const m = String(link || '').match(/\/c\/([^/?#]+)\/(a|p|m)\/([^/?#]+)/);
    if (!m) return empty;
    const courseId = decodeClassroomId_(m[1]);
    const postId = decodeClassroomId_(m[3]);
    let post, text, title = '';
    if (m[2] === 'a') { post = Classroom.Courses.CourseWork.get(courseId, postId); text = post.description; title = post.title; }
    else if (m[2] === 'p') { post = Classroom.Courses.Announcements.get(courseId, postId); text = post.text; }
    else { post = Classroom.Courses.CourseWorkMaterials.get(courseId, postId); text = post.description; title = post.title; }

    // 送り先の判別(全員宛てか、一部の生徒だけか)。個人宛ては individualStudentsOptions に Classroom ユーザーIDが入る
    const audience = {
      mode: post.assigneeMode || 'ALL_STUDENTS',
      studentIds: (post.individualStudentsOptions && post.individualStudentsOptions.studentIds) || [],
    };

    const attachments = (post.materials || []).map(function (x) {
      if (x.driveFile) { const f = x.driveFile.driveFile || {}; return { type: 'drive', title: f.title, url: f.alternateLink, thumb: f.thumbnailUrl || '', fileId: f.id || '' }; }
      if (x.link) return { type: 'link', title: x.link.title || x.link.url, url: x.link.url, thumb: x.link.thumbnailUrl || '' };
      if (x.youtubeVideo) return { type: 'youtube', title: x.youtubeVideo.title, url: x.youtubeVideo.alternateLink, thumb: x.youtubeVideo.thumbnailUrl || '' };
      if (x.form) return { type: 'form', title: x.form.title, url: x.form.formUrl, thumb: x.form.thumbnailUrl || '' };
      return null;
    }).filter(function (a) { return a && a.url; });
    return { attachments: attachments, rawBody: String(text || ''), postTitle: String(title || ''), deleted: false, audience: audience };
  } catch (e) {
    const gone = /not found|404/i.test(String(e.message));
    console.warn('投稿取得失敗(' + (gone ? '削除済み' : 'その他') + '): ' + e.message + ' / link=' + link);
    return { attachments: [], rawBody: '', postTitle: '', deleted: gone, failed: !gone }; // 権限が足りないなどで本文が取れなかった(送らずに、次の確認で読み直す)
  }
}

// Gmailラベル付け
function addLabelInBatches_(label, threads) {
  const BATCH_SIZE = 100;
  for (let i = 0; i < threads.length; i += BATCH_SIZE) {
    label.addToThreads(threads.slice(i, i + BATCH_SIZE));
  }
}

// 通知停止期間判定
function isQuietHour_() {
  const h = Number(Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'H'));
  return h >= QUIET_START_HOUR || h < QUIET_END_HOUR;
}

// Classroomのリンク抽出
function extractClassroomLink_(html, plain) {
  const candidates = [];
  const reHref = /href=["']([^"']+)["']/g;
  let m;
  while ((m = reHref.exec(String(html || '')))) candidates.push(m[1]);
  const reUrl = /https?:\/\/[^\s<>"'【】]+/g;
  while ((m = reUrl.exec(String(plain || '')))) candidates.push(m[0]);

  const urls = [];
  candidates.forEach((raw) => {
    let u = raw.replace(/&amp;/g, '&');
    for (let i = 0; i < 3; i++) {
      const g =
        u.match(/^https:\/\/(?:www\.)?google\.com\/url\?(?:[^#]*&)?(?:q|url)=([^&]+)/) ||
        u.match(/^https:\/\/accounts\.google\.com\/[^?]*\?(?:[^#]*&)?continue=([^&]+)/);
      if (!g) break;
      try { u = decodeURIComponent(g[1]); } catch (e) { u = g[1]; }
    }
    if (/^https:\/\/classroom\.google\.com\//.test(u)) urls.push(u.split(/[?#]/)[0]);
  });
  return urls.find((u) => /\/c\/[^/]+\/(?:p|a|m|sa)\//.test(u)) || urls[0] || null;
}

// ClassroomIDのデコード
function decodeClassroomId_(s) {
  let b = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (b.length % 4) b += '=';
  return Utilities.newBlob(Utilities.base64Decode(b)).getDataAsString();
}


// ==================================================
// 4. プッシュ通知機能
// ==================================================

// 新着通知の送信制御
function notifyFresh_(studentId, fresh) {
  if (fresh.length === 0) return;
  // 通知の設定で、オフの授業・全体オフの分は送らない(お知らせの保存は済んでいる)。
  // 設定が読めなくても、保存と共有は止めない(読めないときは絞り込まず、そのまま続ける)
  let prefs = null;
  try {
    prefs = getNotifyPrefs_(studentId);
  } catch (e) {
    console.error('通知の設定を読めませんでした(絞り込まずに続けます): ' + e);
  }
  if (prefs) {
    fresh = fresh.filter(function (item) {
      return notifyAllowed_(prefs, courseIdFromLink_(item.info.link));
    });
  }
  if (fresh.length === 0) return;
  if (fresh.length < BATCH_THRESHOLD) {
    fresh.forEach(function (item) {
      // 授業の中で共有できる投稿は、最初に見つけた1人が全員分をまとめて送る。済んでいれば、自分では送らない
      try {
        if (notifyShared_(studentId, item)) return;
      } catch (e) {
        console.error('共有通知に失敗(自分に送ります): ' + e);
      }
      const info = item.info;
      const docId = item.docId;
      try {
        // タイトルは授業名だけにする(授業名が無いときは形式名)
        const heading = info.courseName || info.category;
        const body = info.postTitle || info.rawBody || info.title; // 課題・資料は投稿タイトル、お知らせは本文の全文(メールの1行だけでは途中で切れる)
        const url = APP_URL + '?open=' + encodeURIComponent(docId);
        const data = {
          docId: docId,
          category: info.category,
          courseName: info.courseName,
          title: info.title,
          icon: iconOfAttachments_(info.attachments)
        };
        sendPushToStudent_(studentId, heading, body, url, data); // 送り方は push.gs に任せる
      } catch (e) {
        console.error('通知の送信に失敗(' + docId + '): ' + e);
      }
    });
    return;
  }
  // 件数が多いときも、共有通知を先に試し、共有できなかった投稿だけをまとめる
  const fallback = [];
  fresh.forEach(function (item) {
    try {
      if (notifyShared_(studentId, item)) return;
    } catch (e) {
      console.error('共有通知に失敗(一括通知に含めます): ' + e);
    }
    fallback.push(item);
  });

  if (fallback.length === 0) return;

  // タイトルは授業名(重複を除いて全部)。本文は件数と、投稿のタイトルを全部(省略しない)
  const courses = [];
  fallback.forEach(function (x) {
    const c = x.info.courseName;
    if (c && courses.indexOf(c) < 0) courses.push(c);
  });
  const heading = courses.length ? courses.join('・') : '新着のお知らせ';
  const titles = fallback.map(function (x) { return x.info.postTitle || x.info.title; }).join(' / ');
  const body = fallback.length + '件の新着: ' + titles;
  sendPushToStudent_(studentId, heading, body, APP_URL); // 送り方は push.gs に任せる
}


// ==================================================
// 5. Firestore データ保存・連携・トークン生成
// ==================================================

// Firebase認証用のカスタムJWTログイントークンを生成
function getLoginToken() {
  const email = getVerifiedEmail_();
  const info = parseStudentId_(email);
  if (!info) throw new Error('メールアドレスの形式が想定と異なります');

  const sa = JSON.parse(
    PropertiesService.getScriptProperties().getProperty('FIREBASE_SERVICE_ACCOUNT')
  );
  const now = Math.floor(Date.now() / 1000);
  for (let i = 0; i < 3; i++) {
    try { savePushKey_(info.studentId); break; }
    catch (e) {
      console.error('pushKey保存失敗(' + (i + 1) + '回目): ' + e);
      CacheService.getScriptCache().remove('FS_TOKEN'); // 古いトークンが原因のことがあるため、取り直す
      Utilities.sleep(500);
    }
  }
  return signJwt_({
    iss: sa.client_email,
    sub: sa.client_email,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: now,
    exp: now + 300,
    uid: info.studentId,
  }, sa.private_key);
}

// 秘密鍵と生徒IDを基に、HMAC-SHA256を使ってプッシュキーを導出
function derivePushKey_(studentId) {
  const secret = PropertiesService.getScriptProperties().getProperty('PUSH_KEY_SECRET');
  if (!secret) throw new Error('PUSH_KEY_SECRET が設定されていません');
  const bytes = Utilities.computeHmacSha256Signature('push:' + studentId, secret);
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); })
    .join('').slice(0, 32);
}

// Firestoreにユーザーのプッシュキーを保存します。
function savePushKey_(studentId) {
  const url =
    'https://firestore.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID +
    '/databases/(default)/documents/users/' + encodeURIComponent(studentId) +
    '?updateMask.fieldPaths=pushKey';
  const res = UrlFetchApp.fetch(url, {
    method: 'patch',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + getFirestoreToken_() },
    payload: JSON.stringify({ fields: { pushKey: { stringValue: derivePushKey_(studentId) } } }),
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() >= 300) throw new Error('pushKey保存失敗: ' + res.getContentText());
}

// Google アカウントの表示名を users/{生徒ID}.name に保存する(設定画面で表示する用)
// 権限 userinfo.profile が必要。権限を追加した後は、一度 authorizeProfile を手動実行して許可する
function saveDisplayName_(studentId) {
  const res = UrlFetchApp.fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error('氏名の取得に失敗: ' + res.getResponseCode());
  // 学校のアカウントの表示名は「6桁の番号＋名前」なので、先頭の番号を外して保存する
  const name = String(JSON.parse(res.getContentText()).name || '').replace(/^\d{6}(?=\D)/, '').slice(0, 60);
  if (!name) throw new Error('氏名が空です');
  const url =
    'https://firestore.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID +
    '/databases/(default)/documents/users/' + encodeURIComponent(studentId) +
    '?updateMask.fieldPaths=name';
  const saved = UrlFetchApp.fetch(url, {
    method: 'patch',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + getFirestoreToken_() },
    payload: JSON.stringify({ fields: { name: { stringValue: name } } }),
    muteHttpExceptions: true,
  });
  if (saved.getResponseCode() >= 300) throw new Error('name保存失敗: ' + saved.getContentText());
}

// 氏名を、今すぐ保存し直す(エディタから手動で実行する)。設定の名前が「ログイン中のアカウント」のままのときに使う。
// 結果は実行ログに出る。失敗したら、その理由(権限が足りない、氏名が空など)が分かる。
function refreshDisplayName() {
  const props = PropertiesService.getUserProperties();
  const studentId = props.getProperty('studentId');
  if (!studentId) {
    Logger.log('連携されていません(先に setupClassroomNotification を実行してください)');
    return;
  }
  props.deleteProperty('nameSaved');
  try {
    saveDisplayName_(studentId);
    props.setProperty('nameSaved', 'true');
    Logger.log('氏名を保存しました: ' + studentId);
  } catch (e) {
    Logger.log('氏名の保存に失敗: ' + e);
  }
}

// 権限の許可用(エディタから一度だけ実行する)
function authorizeProfile() {
  Logger.log(UrlFetchApp.fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true,
  }).getContentText());
}

// Firestoreにプッシュ通知のpushBrokenを保存
function markPushStatus_(studentId, broken) {
  const url =
    'https://firestore.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID +
    '/databases/(default)/documents/users/' + encodeURIComponent(studentId) +
    '?updateMask.fieldPaths=pushBroken';
  const res = UrlFetchApp.fetch(url, {
    method: 'patch',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + getFirestoreToken_() },
    payload: JSON.stringify({ fields: { pushBroken: { booleanValue: !!broken } } }),
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() >= 300) throw new Error('pushBroken保存失敗: ' + res.getContentText());
}

// プッシュ通知の送信結果を判定し、状態に変化があった場合のみFirestoreの状態を更新
function recordPushResult_(studentId, ok) {
  const broken = !ok;
  const props = PropertiesService.getUserProperties();
  if (broken === (props.getProperty('pushBroken') === '1')) return;
  try {
    markPushStatus_(studentId, broken);
    props.setProperty('pushBroken', broken ? '1' : '0');
  } catch (e) {
    console.error(e);
  }
}

// RSA-SHA256の生成
function signJwt_(payload, privateKey) {
  const enc = (o) => Utilities.base64EncodeWebSafe(JSON.stringify(o)).replace(/=+$/, '');
  const unsigned = enc({ alg: 'RS256', typ: 'JWT' }) + '.' + enc(payload);
  const signature = Utilities.base64EncodeWebSafe(
    Utilities.computeRsaSha256Signature(unsigned, privateKey)
  ).replace(/=+$/, '');
  return unsigned + '.' + signature;
}


// ==================================================
// 6. 開発・テスト用関数
// ==================================================

function resetSetupState() {
  PropertiesService.getUserProperties().deleteAllProperties();
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'checkNewAssignments') ScriptApp.deleteTrigger(t);
  });
  Logger.log('リセット完了');
}

function devImportPast() {
  importPastAnnouncements(100, 90);
}

function testPush() {
  const studentId = PropertiesService.getUserProperties().getProperty('studentId');
  const sent = fcmSendToStudent_(studentId, 'テスト通知', 'これが届けば通知は正常です', null, null);
  Logger.log('studentId=' + studentId + ' / 送れた端末数=' + sent);
}

function testPushWithData() {
  const studentId = PropertiesService.getUserProperties().getProperty('studentId');
  fcmSendToStudent_(
    studentId,
    'テスト通知(data付き)',
    'data付きのテストです',
    APP_URL + '?open=test123',
    {
      docId: 'test123',
      category: '新しい課題',
      courseName: 'テスト授業',
      title: 'テスト課題',
      dueDate: '明日',
      body: 'これはテストの本文です。'
    }
  );
}

function testSend() {
  const info = parseStudentId_(Session.getEffectiveUser().getEmail());
  const sent = fcmSendToStudent_(info.studentId, "テスト通知", "GASからのテスト送信です", null, null);
  console.log("送れた端末数=" + sent);
}

function makePushKeySecret() {
  const p = PropertiesService.getScriptProperties();
  if (p.getProperty('PUSH_KEY_SECRET')) throw new Error('既に設定済みです。再生成すると全員の通知が止まります');
  p.setProperty('PUSH_KEY_SECRET', Utilities.getUuid() + Utilities.getUuid());
}

function testPushNew() {
  const studentId = PropertiesService.getUserProperties().getProperty('studentId');
  const sent = fcmSendToStudent_(studentId, 'テスト通知(新方式)', 'PCとスマホに届くか確認', null, null);
  Logger.log('送れた端末数=' + sent);
}

