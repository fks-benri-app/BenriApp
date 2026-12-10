// Realtime Database の読み書き(REST)。常時のつながりは使わない(同時接続数の上限のため)。
// ・読むのは起動時と、一定時間ごと・画面に戻ったときだけ(announcements.js が決める)
// ・書くのは既読・未読の印と、通知の設定の写しだけ
import { auth } from './firebase';
import { firebaseConfig } from '../../config';

// RTDB の鍵(投稿の鍵を URL の形にして、キーに使えない「.」を「,」、「%」を「~」にする)。GAS の unreadKey_ と同じ作り方。
// 「%2E」にすると、RTDB が「.」に戻してしまい、書けない恐れがあるため、安全な文字だけにする
export const readKeyOf = (postKey) => encodeURIComponent(postKey).replace(/[.%]/g, (c) => (c === '.' ? ',' : '~'));

// 中途半端な回線で応答が無いとき、上限を過ぎたら諦める(呼び出し側は例外を受けて、端末の保存で表示を続ける)
const RTDB_TIMEOUT_MS = 8000;

// ログイン中の本人のトークンで、RTDB を1回だけ呼ぶ。body が無ければ読む。失敗したら例外
async function rtdb(method, path, { body, query = '' } = {}) {
  const user = auth.currentUser;
  if (!user) throw new Error('未ログイン');
  if (!navigator.onLine) throw new Error('オフライン');
  const token = await user.getIdToken();
  const qs = [query, 'auth=' + encodeURIComponent(token)].filter(Boolean).join('&');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), RTDB_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(firebaseConfig.databaseURL + '/' + path + '.json?' + qs, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error('RTDB ' + res.status);
  return res.status === 204 ? null : res.json();
}

// 未読の印を消す(既読にしたとき)
export const clearUnread = (studentId, postKey) => rtdb('DELETE', 'unread/' + studentId + '/' + readKeyOf(postKey));

// 既読の印: state/{生徒ID}/{投稿の鍵} = 投稿の受け取った時刻。印がある = 既読、無い = 未読(7日以内のものだけ未読として出す)
export const setRead = (studentId, postKey, receivedAtMs) => rtdb('PUT', 'state/' + studentId + '/' + readKeyOf(postKey), { body: receivedAtMs });

// 通知の設定の写し(prefs/{生徒ID})。GAS が読む
export const setPrefsMirror = (studentId, prefs) => rtdb('PUT', 'prefs/' + studentId, { body: prefs });
// 本人の未承認の予定表の案を、日付ごとに写す(mine/{M-D}/{生徒ID} に、その日の案の JSON)。学校の通知は、今日の分だけ読む
let mineDays = []; // 書いた日付(この端末で書いたもの。消すときに使う)
export async function setMineMirror(studentId, json) {
  let list = [];
  try { list = JSON.parse(json) || []; } catch { list = []; }
  const days = {};
  list.forEach((x) => { const [m, d] = String(x.date).split(/[/-]/).slice(-2).map(Number); (days[m + '-' + d] ||= []).push(x); });
  const writes = Object.keys(days).map((day) => rtdb('PUT', 'mine/' + day + '/' + studentId, { body: JSON.stringify(days[day]) }));
  mineDays.filter((day) => !days[day]).forEach((day) => writes.push(rtdb('DELETE', 'mine/' + day + '/' + studentId)));
  mineDays = Object.keys(days);
  await Promise.all(writes);
}

// リマインドの時刻を、サーバーにも残す。時刻になったら GAS が端末へ通知を送る(アプリを閉じていても届く)
export const setReminderRemote = (studentId, id, at) => rtdb('PUT', 'dueReminders/' + studentId + '_' + readKeyOf(id), { body: { at, id, sid: studentId } });
export const clearReminderRemote = (studentId, id) => rtdb('DELETE', 'dueReminders/' + studentId + '_' + readKeyOf(id));

// 既読の印のうち、since(投稿の時刻)以降のものを取る(キーは readKeyOf の形)
export const fetchReadState = async (studentId, sinceMs) => (
  (await rtdb('GET', 'state/' + studentId, { query: 'orderBy=' + encodeURIComponent('"$value"') + '&startAt=' + sinceMs })) || {}
);

// 自分の授業ごとの時刻(courseSeq/{授業ID})を取る。{授業ID: 時刻}
export async function fetchCourseSeq(ids) {
  const out = {};
  await Promise.all(ids.map(async (c) => { out[c] = await rtdb('GET', 'courseSeq/' + encodeURIComponent(c)); }));
  return out;
}
