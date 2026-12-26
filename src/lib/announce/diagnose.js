// 投稿が出ない原因を調べるための、この端末の状態の文章(設定の「配信の診断」)。
import { claimedCourseIds } from '../data/claims';
import { loadFirestore } from '../data/firestoreLazy';
import { peekLive } from '../data/liveStore';
import { fetchCourseSeq } from '../data/seq';

const at = (ms) => (ms ? new Date(ms).toLocaleString('ja-JP') : '-');
const fail = (e) => 'エラー: ' + (e.code || '') + ' ' + e.message;

export async function diagnoseDelivery(studentId) {
  const lines = ['診断 ' + at(Date.now()), 'オンライン: ' + navigator.onLine];
  try {
    const { fs, db } = await loadFirestore();
    const claimed = await claimedCourseIds();
    const courses = (await fs.getDocsFromServer(fs.collection(db, 'users', studentId, 'courses'))).docs.map((d) => d.id);
    const usable = courses.filter((c) => claimed.includes(c));
    lines.push('所属の授業: ' + courses.length + ' / 読める授業: ' + usable.length);
    lines.push('権限が無い授業: ' + (courses.filter((c) => !claimed.includes(c)).join(',') || 'なし'));
    if (usable.length > 30) lines.push('30件を超えて読まれない授業: ' + usable.slice(30).join(','));

    const saved = peekLive('seq:' + studentId);
    lines.push('前回の確認: ' + at(saved?.at));
    try {
      const seq = await fetchCourseSeq(courses);
      courses.forEach((c) => lines.push('授業 ' + c + ': サーバー ' + at(seq[c]) + ' / 端末 ' + at(saved?.seq?.[c])));
    } catch (e) { lines.push('授業の時刻 ' + fail(e)); }

    lines.push('端末の一覧の最新: ' + at(peekLive('lastFeed:' + studentId)?.[0]?.receivedAtMs));
    if (usable.length) {
      try {
        const snap = await fs.getDocsFromServer(fs.query(
          fs.collectionGroup(db, 'posts'),
          fs.where('courseId', 'in', usable.slice(0, 30)),
          fs.orderBy('receivedAt', 'desc'),
          fs.limit(5)
        ));
        snap.docs.forEach((d) => lines.push('サーバーの投稿: ' + d.data().courseId + ' ' + d.id + ' ' + at(d.data().receivedAt?.toMillis())));
      } catch (e) { lines.push('投稿の読み取り ' + fail(e)); }
    }
  } catch (e) { lines.push(fail(e)); }
  return lines.join('\n');
}
