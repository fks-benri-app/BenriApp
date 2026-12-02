// 授業ごとの「最後に変わった時刻」(Realtime Database の courseSeq)を見る。変わったときだけ Firestore を読むため。
import { getDatabase, ref, onValue, remove } from 'firebase/database';
import { app } from './firebase';

let db = null;

// 未読の印を消す(既読にしたとき)。鍵は GAS と同じ作り方(投稿の鍵を URL の形にして、「.」を %2E にする)
export function clearUnread(studentId, postKey) {
  db = db || getDatabase(app);
  return remove(ref(db, 'unread/' + studentId + '/' + encodeURIComponent(postKey).replace(/\./g, '%2E')));
}

// 授業ID → 時刻 の全体を、変わるたびに onChange に渡す。戻り値は購読の解除
export function watchCourseSeq(onChange, onError) {
  db = db || getDatabase(app);
  return onValue(ref(db, 'courseSeq'), (snap) => onChange(snap.val() || {}), onError);
}
