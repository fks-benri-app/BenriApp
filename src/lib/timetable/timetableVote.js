// 臨時版の案に投票する。GAS が、記録と確定を行う。
import { gasJsonp } from '../material/gasFetch';

export async function voteTimetable({ date, key, candidate }) {
  const res = await gasJsonp({ action: 'vote', date, key, candidate: JSON.stringify(candidate) });
  if (!res || res.error) throw new Error(res?.error || '投票できませんでした');
  return res; // { counts, total, threshold, confirmed }
}
