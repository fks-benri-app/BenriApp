// 授業ごとの「最後に変わった時刻」(Realtime Database の courseSeq)を見る。変わったときだけ Firestore を読むため。
import { getDatabase, ref, onValue } from 'firebase/database';
import { app } from './firebase';

let db = null;

// 授業ID → 時刻 の全体を、変わるたびに onChange に渡す。戻り値は購読の解除
export function watchCourseSeq(onChange, onError) {
  db = db || getDatabase(app);
  return onValue(ref(db, 'courseSeq'), (snap) => onChange(snap.val() || {}), onError);
}
