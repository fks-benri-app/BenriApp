// 本人の所属授業の権限(カスタムクレーム courses)を読む・取り直す。投稿の読み取りは、この一覧の授業だけ通る(ルール側)。
import { onIdTokenChanged } from 'firebase/auth';
import { auth } from './firebase';

export const CLAIMS_EVENT = 'course-claims';

export async function claimedCourseIds() {
  try {
    const r = await auth.currentUser?.getIdTokenResult();
    return Array.isArray(r?.claims?.courses) ? r.claims.courses : [];
  } catch {
    return [];
  }
}

// GAS が権限を書いたあとに呼ぶ。トークンを取り直し、読み直しを知らせる
export async function refreshClaims() {
  try { await auth.currentUser?.getIdToken(true); } catch { /* 次の機会に反映される */ }
  window.dispatchEvent(new Event(CLAIMS_EVENT));
}

// トークンが変わったら(1時間ごとの自然な更新も含む)知らせる。権限は、取り直したトークンにだけ入る
export function watchClaims(onChange) {
  return onIdTokenChanged(auth, onChange);
}
