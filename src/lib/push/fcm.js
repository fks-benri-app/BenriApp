// FCM の登録トークンを取る(段階2の試験用)
// 取ったトークンは、ログイン済みなら users/{生徒ID}/fcmTokens に保存する(GAS が読む)。
// 通知の許可は、ボタンを押したとき(ユーザーの操作の中)でしか求められない。ページを開いた時点では求めない。
import { getMessaging, getToken, isSupported, onMessage } from 'firebase/messaging';
import { app } from '../data/firebase';
import { CONFIG } from '../../config';
import { saveFcmTokenRemote, deleteFcmTokenRemote } from '../data/firestoreLazy';
import { isPushOffByUser, setPushOffByUser } from './pushOffFlag';
import { storage } from '../data/storage';

// 登録トークンの保存は、トークンが変わったとき、または前回から1日たったときだけ(起動のたびに書かない)
const TOKEN_SAVE_INTERVAL_MS = 24 * 60 * 60 * 1000;
export function tokenNeedsSave(saved, token, now = Date.now()) {
  if (!saved || !saved.token || !saved.at) return true;
  return saved.token !== token || now - saved.at >= TOKEN_SAVE_INTERVAL_MS;
}
const savedKey = (studentId) => 'fcmTokenSaved:' + studentId;
function readSaved(studentId) {
  try { return JSON.parse(storage.get(savedKey(studentId)) || 'null'); } catch { return null; }
}

const BASE = import.meta.env.BASE_URL; // 例: /BenriApp/

// 端末がこの方法で通知を受けられるか(ブラウザ・iPhone のホーム画面の状態を含む)
export async function fcmSupported() {
  try {
    return await isSupported();
  } catch {
    return false;
  }
}

// 通知を許可してもらい、登録トークンを返す。ボタンのクリックの中から呼ぶこと
// onPermissionDone は、許可が終わったあとに一度だけ呼ばれる(待ち時間の表示に使う)
export async function requestFcmToken(onPermissionDone) {
  if (!('Notification' in window)) throw new Error('この端末では通知を使えません');
  if (!(await fcmSupported())) throw new Error('この端末・ブラウザは FCM に対応していません(iPhone はホーム画面から開いてください)');

  const permission = await Notification.requestPermission();
  if (onPermissionDone) onPermissionDone();
  if (permission !== 'granted') throw new Error('通知が許可されませんでした');

  // FCM 専用の Service Worker を、/BenriApp/fcm/ のスコープで登録する(アプリのオフライン用 SW とは分ける)
  const registration = await navigator.serviceWorker.register(`${BASE}fcm/firebase-messaging-sw.js`, {
    scope: `${BASE}fcm/`,
  });
  const messaging = getMessaging(app);
  const token = await getToken(messaging, {
    vapidKey: CONFIG.FCM_VAPID_KEY,
    serviceWorkerRegistration: registration,
  });
  if (!token) throw new Error('登録トークンを取れませんでした');
  return token;
}

// 通知を許可してもらい、この端末の登録トークンを本人の端末として保存する。ボタンのクリックの中から呼ぶこと。
// 戻り値: { ok: true } か、{ ok: false, reason: 'denied' | 'failed' }
export async function enableFcmForStudent(studentId, onPermissionDone) {
  setPushOffByUser(false);
  try {
    const token = await requestFcmToken(onPermissionDone);
    await registerFcmToken(studentId, token);
    return { ok: true };
  } catch (e) {
    console.warn('[enableFcmForStudent] 失敗', e);
    const denied = typeof Notification !== 'undefined' && Notification.permission === 'denied';
    return { ok: false, reason: denied ? 'denied' : 'failed' };
  }
}

// 登録トークンを、本人の users/{生徒ID}/fcmTokens に保存する(GAS が読んで、授業のトピックへ購読させる)。
// Firestore のルールで、ログイン中の本人の端末だけが書ける。GAS の URL も pushKey も使わない。
export async function registerFcmToken(studentId, token) {
  await saveFcmTokenRemote(studentId, token);
  return true;
}

// 通知が許可済みの端末だけ、登録トークンを取り直して保存する(updatedAt が新しくなる)。
// 許可していない端末では、何もしない(許可のダイアログは出さない)。
export async function refreshFcmTokenIfGranted(studentId) {
  if (!studentId) return false;
  if (isPushOffByUser()) return false; // 利用者がこの端末の通知をオフにしている
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
  if (!(await fcmSupported())) return false;
  // 許可済みなので、ここでは Service Worker を登録するだけ(許可のダイアログは出ない)
  const registration = await navigator.serviceWorker.register(`${BASE}fcm/firebase-messaging-sw.js`, {
    scope: `${BASE}fcm/`,
  });
  const messaging = getMessaging(app);
  const token = await getToken(messaging, { vapidKey: CONFIG.FCM_VAPID_KEY, serviceWorkerRegistration: registration });
  if (!token) return false;
  if (!tokenNeedsSave(readSaved(studentId), token)) return true; // 同じトークンを、最近保存したばかり
  await registerFcmToken(studentId, token);
  storage.set(savedKey(studentId), JSON.stringify({ token, at: Date.now() })); // 保存できたときだけ覚える
  return true;
}

// この端末の登録トークンを消す(利用者が通知をオフにしたとき)。消すと、FCM はこの端末に送らない
export async function removeFcmTokenForThisDevice(studentId) {
  if (!studentId || !(await fcmSupported())) return false;
  const registration = await navigator.serviceWorker.getRegistration(`${BASE}fcm/`);
  if (!registration) return false;
  const token = await getToken(getMessaging(app), { vapidKey: CONFIG.FCM_VAPID_KEY, serviceWorkerRegistration: registration });
  if (!token) return false;
  await deleteFcmTokenRemote(studentId, token);
  return true;
}

// アプリを開いている間に届いた通知を、画面の通知として出す。
// (開いているときは、SDK が自動で表示しないため)。戻り値は購読を止める関数。
export async function listenForegroundMessages() {
  if (!(await fcmSupported())) return () => {};
  const messaging = getMessaging(app);
  // 背景で届いた通知は、SW(firebase-messaging-sw.js)が知らせてくる
  const onSwMessage = (e) => { if (e.data && e.data.type === 'benri:push') window.dispatchEvent(new Event('benri:push')); };
  navigator.serviceWorker?.addEventListener('message', onSwMessage);
  const stop = onMessage(messaging, (payload) => {
    window.dispatchEvent(new Event('benri:push')); // 投稿の一覧に、すぐ新しい投稿を読みに行かせる
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const data = payload.data || {};
    const title = payload.notification?.title || data.title || 'お知らせ';
    const body = payload.notification?.body || data.body || '';
    const url = data.docId
      ? `${location.origin}${BASE}?open=${encodeURIComponent(data.docId)}`
      : `${location.origin}${BASE}`;
    navigator.serviceWorker
      .getRegistration(`${BASE}fcm/`)
      .then((reg) => {
        // SW 経由で出すと、通知を押したときに SW が url を開く(ページの外でも動く)
        if (reg) return reg.showNotification(title, { body, icon: data.icon || undefined, tag: data.docId || undefined, data: { url } });
        return new Notification(title, { body });
      })
      .catch(() => {});
  });
  return () => { navigator.serviceWorker?.removeEventListener('message', onSwMessage); stop(); };
}
