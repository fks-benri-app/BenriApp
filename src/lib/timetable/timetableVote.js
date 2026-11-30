// 臨時版の案に投票する。GAS が、記録と確定を行う。
import { gasJsonp } from '../material/gasFetch';

export async function voteTimetable({ date, key, candidate }) {
  const res = await gasJsonp({ action: 'vote', date, key, candidate: JSON.stringify(candidate) });
  if (!res || res.error) throw new Error(res?.error || '投票できませんでした');
  return res; // { counts, total, threshold, confirmed }
}

// 修正の案(提案版)や授業変更の案(臨時版)を出す。日付が 'base' なら提案版に入る
export async function proposeTimetable({ date, key, candidate }) {
  const res = await gasJsonp({ action: 'propose', date, key, candidate: JSON.stringify(candidate) });
  if (!res || res.error) throw new Error(res?.error || '案を出せませんでした');
  return res; // { added }
}
