// ==================================================
// FCM(Firebase Cloud Messaging)の送信と、トピック購読(段階2)
//
// 方針(docs/notification-spec.md の「通知(FCM)」)
//  ・全員宛ては、授業ごとのトピック(course_授業ID)へ1回だけ送る。
//  ・個人宛ては、対象の登録トークンへ直接送る。
//  ・購読は、FCM v1 の topicSubscriptions を、登録トークン1件ずつ呼ぶ。
//  ・認証は、既存の FIREBASE_SERVICE_ACCOUNT で OAuth2 のアクセストークンを作る(スコープは firebase.messaging)。
//
// 注意
//  ・USE_FCM が false の間は、送信しない。
//  ・テストは、GAS エディタから testFcmSubscribe / testFcmSend を実行して行う。
//    そのためにスクリプトプロパティ TEST_FCM_TOKEN に、テスト端末の登録トークンを入れておく。
//  ・登録トークンは、ログや画面に全文を出さない(末尾だけ出す)。
// ==================================================
const USE_FCM = true; // 送信(push.gs から呼ばれる)
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

// 授業のトピック名(例: course_123456)。授業IDは数字なので、そのまま使える
function topicForCourse_(courseId) {
  return 'course_' + String(courseId).replace(/[^a-zA-Z0-9_.~%-]/g, '_');
}

// FCM を呼ぶためのアクセストークン(サービスアカウントの JWT から取る。キャッシュは50分)
function getFcmAccessToken_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('FCM_TOKEN');
  if (cached) return cached;

  const sa = JSON.parse(PropertiesService.getScriptProperties().getProperty('FIREBASE_SERVICE_ACCOUNT'));
  const now = Math.floor(Date.now() / 1000);
  const jwt = signJwt_({
    iss: sa.client_email,
    scope: FCM_SCOPE,
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }, sa.private_key);

  const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', {
    method: 'post',
    payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt },
    muteHttpExceptions: true,
  });
  const json = JSON.parse(res.getContentText());
  if (!json.access_token) throw new Error('FCMトークン取得失敗: ' + res.getContentText());
  cache.put('FCM_TOKEN', json.access_token, 3000); // 有効期限3600秒より短く
  return json.access_token;
}

// FCM v1 の API を呼ぶ共通処理(プロジェクトは Firestore と同じ)
function fcmRequest_(path, method, bodyObj) {
  const opts = {
    method: method,
    headers: { Authorization: 'Bearer ' + getFcmAccessToken_() },
    muteHttpExceptions: true,
  };
  if (bodyObj) {
    opts.contentType = 'application/json';
    opts.payload = JSON.stringify(bodyObj);
  }
  return UrlFetchApp.fetch('https://fcm.googleapis.com/v1/projects/' + FIRESTORE_PROJECT_ID + path, opts);
}

// 通知の右側の画像: 投稿の一番上の添付のサムネイル(無ければ空。空のときは後で既定の画像にする)
function iconOfAttachments_(attachments) {
  const first = Array.isArray(attachments) ? attachments[0] : null;
  return first && first.thumb ? String(first.thumb) : '';
}

// 通知を1件送る。target は { topic: 'course_…' } か { token: '…' }。
// data の値は、FCM の仕様で文字列にそろえる。戻り値は { ok, code, detail }。
function fcmSend_(target, title, body, url, data) {
  const dataStr = {};
  Object.keys(data || {}).forEach(function (k) {
    dataStr[k] = data[k] == null ? '' : String(data[k]);
  });
  const icon = dataStr.icon || ''; // 通知の右側の画像(data.icon)
  const message = Object.assign({}, target, {
    notification: { title: String(title || ''), body: String(body || '') },
    data: dataStr,
    webpush: Object.assign({ fcm_options: { link: url || APP_URL } }, icon ? { notification: { icon: icon } } : {}),
  });
  const res = fcmRequest_('/messages:send', 'post', { message: message });
  const code = res.getResponseCode();
  if (code === 200) return { ok: true, code: code, detail: res.getContentText() };
  // 404(UNREGISTERED など)は、登録トークンが無効。掃除の対象にする
  return { ok: false, code: code, detail: res.getContentText() };
}

// 登録トークンを、トピックに購読させる。戻り値は { code, body }(呼び出し側で判断する)
function fcmSubscribeTopicCode_(token, topic) {
  const res = fcmRequest_(
    '/registrations/' + token + '/topicSubscriptions?topic_name=' + encodeURIComponent(topic),
    'post',
    {}
  );
  const code = res.getResponseCode();
  if (code !== 200 && code !== 409) console.error('トピック購読に失敗(' + code + '): ' + res.getContentText());
  return { code: code, body: res.getContentText() };
}

// 購読させる。すでに購読ずみ(409)も成功とみなす
function fcmSubscribeTopic_(token, topic) {
  const code = fcmSubscribeTopicCode_(token, topic).code;
  return code === 200 || code === 409;
}

// 登録トークンを、トピックから外す。購読していない(404)も、外れている状態なので成功とみなす
function fcmUnsubscribeTopic_(token, topic) {
  const res = fcmRequest_('/registrations/' + token + '/topicSubscriptions/' + encodeURIComponent(topic), 'delete');
  const code = res.getResponseCode();
  if (code !== 200 && code !== 404) console.error('トピック購読の解除に失敗(' + code + '): ' + res.getContentText());
  return code === 200 || code === 404;
}

// ----- 購読の同期(生徒の GAS が、所属授業に合わせて端末をトピックへ入れる) -----
const FCM_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000; // アプリを開いたときの同期は、1日1回まで
const FCM_SAFETY_SYNC_MS = 7 * 24 * 60 * 60 * 1000; // 印を取りこぼしたときの保険(通常は印が付いたときだけ同期する)
const FCM_TOKEN_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000; // 60日、アプリが開かれていない端末は消す

// Firestore のコレクションの文書を、すべて取る(ページを分けて読む)
function fsListDocs_(path) {
  const docs = [];
  let pageToken = '';
  for (let i = 0; i < 10; i++) {
    const res = fsRequest_(
      fsDocUrl_(path) + '?pageSize=300' + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''),
      'get'
    );
    if (res.getResponseCode() === 404) break; // まだ1件も無い集まり(新しく登録した生徒の所属など)は、空として扱う
    if (res.getResponseCode() !== 200) throw new Error('一覧の取得失敗(' + path + '): ' + res.getContentText());
    const json = JSON.parse(res.getContentText());
    (json.documents || []).forEach(function (d) { docs.push(d); });
    pageToken = json.nextPageToken || '';
    if (!pageToken) break;
  }
  return docs;
}

// 生徒の登録トークン(端末)を、所属授業のトピックすべてに購読させる。
// 購読は冪等(すでにあれば 409 で成功扱い)なので、毎回全部を呼んでよい。
// 所属授業のうち、通知オフ(notifyPrefs.offCourses)のものは購読を外す。
// 無効になった端末(UNREGISTERED)は、users/{生徒ID}/fcmTokens から消す。
// 購読を合わせ直す必要があると印を付ける(次の Gmail の確認で同期する)
function markFcmDirty_() {
  PropertiesService.getUserProperties().setProperty('fcmDirty', '1');
}

function fcmSyncStudent_(studentId) {
  setReadLabel_('fcmSyncStudent');
  if (!USE_FCM) return;
  const props = PropertiesService.getUserProperties();
  const last = Number(props.getProperty('fcmSyncAt') || 0);
  const dirty = props.getProperty('fcmDirty') === '1'; // 所属の授業が増えた、またはアプリを開いた
  if (!dirty && Date.now() - last < FCM_SAFETY_SYNC_MS) return;

  const base = '/users/' + encodeURIComponent(studentId);
  const userRes = fsRequest_(fsDocUrl_(base), 'get');
  if (userRes.getResponseCode() !== 200) throw new Error('生徒の情報の取得失敗: ' + userRes.getContentText());
  const offCourses = notifyPrefsFrom_(JSON.parse(userRes.getContentText()).fields).offCourses;

  const courses = fsListDocs_(base + '/courses').map(function (d) {
    return decodeURIComponent(d.name.split('/').pop());
  });
  const tokens = fsListDocs_(base + '/fcmTokens')
    .map(function (d) {
      const f = d.fields || {};
      return {
        docId: d.name.split('/').pop(),
        token: f.token ? f.token.stringValue : '',
        updatedAt: f.updatedAt ? f.updatedAt.timestampValue : '',
      };
    })
    .filter(function (t) { return !!t.token; });

  const stats = { on: 0, off: 0, ng: 0, removed: 0 };
  tokens.forEach(function (t) {
    let dead = false;
    // アプリは起動のたびに updatedAt を新しくする。長く開かれていない端末は、もう使われていないとみなして消す
    if (t.updatedAt && Date.now() - Date.parse(t.updatedAt) > FCM_TOKEN_MAX_AGE_MS) {
      const old = fsRequest_(fsDocUrl_(base + '/fcmTokens/' + t.docId), 'delete');
      if (old.getResponseCode() < 300) stats.removed++;
      else console.error('古い端末の削除に失敗: ' + old.getContentText());
      return;
    }
    courses.forEach(function (courseId) {
      if (dead) return;
      const topic = topicForCourse_(courseId);
      if (offCourses.indexOf(courseId) >= 0) {
        if (fcmUnsubscribeTopic_(t.token, topic)) stats.off++;
        else stats.ng++;
        return;
      }
      const r = fcmSubscribeTopicCode_(t.token, topic);
      if (r.code === 200 || r.code === 409) {
        stats.on++;
      } else if (r.code === 404 && r.body.indexOf('UNREGISTERED') >= 0) {
        // 端末がアプリを消した、または登録が無効。この端末はもう使えないので消す
        dead = true;
        const del = fsRequest_(fsDocUrl_(base + '/fcmTokens/' + t.docId), 'delete');
        if (del.getResponseCode() < 300) stats.removed++;
        else console.error('無効な端末の削除に失敗: ' + del.getContentText());
      } else {
        stats.ng++;
      }
    });
  });
  props.setProperty('fcmSyncAt', String(Date.now()));
  props.deleteProperty('fcmDirty');
  console.log('FCM購読の同期: 授業' + courses.length + '件 × 端末' + tokens.length + '件 / 購読' + stats.on +
    ' 解除' + stats.off + ' 削除' + stats.removed + ' 失敗' + stats.ng);
}

// ----- 送信。USE_FCM が false の間は何もしない -----

// 授業のトピックへ1件送る(授業の購読している全端末へ届く)。共有通知の送る役が、1回だけ呼ぶ
// 授業のトピックへ送る。いまは使っていない(目標の授業ごとの保存に移ったときに使う)
function fcmSendToCourse_(courseId, title, body, url, data) {
  if (!USE_FCM) return;
  const r = fcmSend_({ topic: topicForCourse_(courseId) }, title, body, url, data);
  if (!r.ok) console.error('FCMトピック送信失敗(' + r.code + '): ' + r.detail);
}

// 生徒の登録トークンすべてに、1件ずつ送る(個人宛て・まとめ通知)。送れた数を返す。
function fcmSendToStudent_(studentId, title, body, url, data) {
  if (!USE_FCM) return 0;
  let docs = [];
  try {
    docs = fsListDocs_('/users/' + encodeURIComponent(studentId) + '/fcmTokens');
  } catch (e) {
    console.error('FCMトークンの読み込みに失敗: ' + e);
    return 0;
  }
  let sent = 0;
  docs.forEach(function (d) {
    const f = d.fields || {};
    if (!f.token) return;
    try {
      const r = fcmSend_({ token: f.token.stringValue }, title, body, url, data);
      if (r.ok) sent++;
      else console.error('FCM送信失敗(' + r.code + ')'); // 無効な端末は、購読の同期のときに消す
    } catch (e) {
      console.error('FCM送信に失敗: ' + e);
    }
  });
  return sent;
}

// ----- 登録トークンの保存は、アプリが Firestore へ直接書く(GAS は経由しない) -----
// pushKey を URL に載せる GET の口は、2026-11 に廃止(URL のログに残るため)。

// ----- テスト用(GAS エディタから手動で実行する) -----
function getTestFcmToken_() {
  const token = PropertiesService.getScriptProperties().getProperty('TEST_FCM_TOKEN');
  if (!token) throw new Error('スクリプトプロパティ TEST_FCM_TOKEN に、テスト端末の登録トークンを入れてください');
  return token;
}

// テスト端末を、テスト用のトピック(course_test)に購読させる
function testFcmSubscribe() {
  const token = getTestFcmToken_();
  const ok = fcmSubscribeTopic_(token, topicForCourse_('test'));
  Logger.log('購読: ' + (ok ? '成功' : '失敗') + ' (末尾 ' + token.slice(-6) + ')');
}

// テスト端末に、1件だけ直接送る
function testFcmSend() {
  const token = getTestFcmToken_();
  const r = fcmSend_({ token: token }, 'テスト授業', 'FCM の送信テスト', APP_URL, { docId: 'test', kind: 'test' });
  Logger.log('送信: ' + JSON.stringify(r));
}

// テスト用のトピックに送る。testFcmSubscribe で購読した端末に届く
function testFcmSendTopic() {
  const r = fcmSend_({ topic: topicForCourse_('test') }, 'テスト授業', 'トピックへの送信テスト', APP_URL, { docId: 'test', kind: 'test' });
  Logger.log('トピック送信: ' + JSON.stringify(r));
}
