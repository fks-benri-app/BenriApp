// 時間割のシートから、クラスの表(見出し＋1〜7限)を GAS 経由で取る。
import { gasJsonp } from '../material/gasFetch';
import { blockRangeOf } from './sheetLayout';

export async function fetchTimetableBlock(key) {
  const range = blockRangeOf(key);
  if (!range) throw new Error(`この授業の表が見つかりません: ${key}`);
  const res = await gasJsonp({ action: 'timetable', range });
  if (!res || res.error) throw new Error(res?.error || '時間割を取得できませんでした');
  return res; // 1行目が見出し(鍵・月〜金・特)、2〜8行目が1〜7限
}
