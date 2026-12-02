// 授業ごとの「最後に変わった時刻」(Realtime Database の courseSeq)を見る。変わったときだけ Firestore を読むため。
import { getDatabase, ref, onValue, remove, set } from 'firebase/database';
import { app } from './firebase';

let db = null;

// RTDB の鍵(投稿の鍵を URL の形にして、「.」を %2E にする)。GAS の unreadKey_ と同じ作り方
export const readKeyOf = (postKey) => encodeURIComponent(postKey).replace(/\./g, '%2E');

// 未読の印を消す(既読にしたとき)
export function clearUnread(studentId, postKey) {
  db = db || getDatabase(app);
  return remove(ref(db, 'unread/' + studentId + '/' + readKeyOf(postKey)));
}

// 既読の印: state/{生徒ID}/{投稿の鍵} = 投稿の受け取った時刻。印がある = 既読、無い = 未読(7日以内のものだけ未読として出す)
export function setRead(studentId, postKey, receivedAtMs) {
  db = db || getDatabase(app);
  return set(ref(db, 'state/' + studentId + '/' + readKeyOf(postKey)), receivedAtMs);
}

// 既読の印の全体を、変わるたびに onChange に渡す(キーは readKeyOf の形)
export function watchReadState(studentId, onChange, onError) {
  db = db || getDatabase(app);
  return onValue(ref(db, 'state/' + studentId), (snap) => onChange(snap.val() || {}), onError);
}

// 通知の設定の写し(prefs/{生徒ID})。GAS が読む
export function setPrefsMirror(studentId, prefs) {
  db = db || getDatabase(app);
  return set(ref(db, 'prefs/' + studentId), prefs);
}

// 授業ID → 時刻 の全体を、変わるたびに onChange に渡す。戻り値は購読の解除
export function watchCourseSeq(onChange, onError) {
  db = db || getDatabase(app);
  return onValue(ref(db, 'courseSeq'), (snap) => onChange(snap.val() || {}), onError);
}
