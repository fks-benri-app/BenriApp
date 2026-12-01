// 生徒ごとの「最後に変わった時刻」(Realtime Database の seq/{生徒ID})を見る。変わったときだけ Firestore を読むため。
import { getDatabase, ref, onValue } from 'firebase/database';
import { app } from './firebase';

let db = null;

// 値が変わるたびに onChange(時刻 または null)。戻り値は購読の解除
export function watchSeq(studentId, onChange, onError) {
  db = db || getDatabase(app);
  return onValue(ref(db, 'seq/' + studentId), (snap) => onChange(snap.val()), onError);
}
