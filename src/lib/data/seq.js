// Realtime Database の読み書き(REST)。常時のつながりは使わない(同時接続数の上限のため)。
// ・読むのは起動時と、一定時間ごと・画面に戻ったときだけ(announcements.js が決める)
// ・書くのは既読・未読の印と、通知の設定の写しだけ
import { auth } from './firebase';
import { firebaseConfig } from '../../config';

// RTDB の鍵(投稿の鍵を URL の形にして、「.」を %2E にする)。GAS の unreadKey_ と同じ作り方
export const readKeyOf = (postKey) => encodeURIComponent(postKey).replace(/\./g, '%2E');

// ログイン中の本人のトークンで、RTDB を1回だけ呼ぶ。body が無ければ読む。失敗したら例外
async function rtdb(method, path, { body, query = '' } = {}) {
  const user = auth.currentUser;
  if (!user) throw new Error('未ログイン');
  const token = await user.getIdToken();
  const res = await fetch(firebaseConfig.databaseURL + '/' + path + '.json' + (query ? '?' + query : ''), {
    method,
    headers: {
      Authorization: `Bearer ${token}`, // トークンを URL に残さない
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000), // 応答が返らないまま止まらないようにする
  });
  if (!res.ok) throw new Error('RTDB ' + res.status);
  return res.status === 204 ? null : res.json();
}

// 未読の印を消す(既読にしたとき)
export const clearUnread = (studentId, postKey) => rtdb('DELETE', 'unread/' + studentId + '/' + readKeyOf(postKey));

// 既読の印: state/{生徒ID}/{投稿の鍵} = 投稿の受け取った時刻。印がある = 既読、無い = 未読(7日以内のものだけ未読として出す)
export const setRead = (studentId, postKey, receivedAtMs) => rtdb('PUT', 'state/' + studentId + '/' + readKeyOf(postKey), { body: receivedAtMs });

// 通知の設定の写し(prefs/{生徒ID})。GAS が読む
export const setPrefsMirror = (studentId, prefs) => rtdb('PUT', 'prefs/' + studentId, { body: prefs });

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
