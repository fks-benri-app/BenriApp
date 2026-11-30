// 時間割のシートのタブを、GAS 経由で読む。範囲を省くと、タブ全体。
import { gasJsonp } from '../material/gasFetch';
import { blockRangeOf } from './sheetLayout';

export async function fetchSheetTab(tab, range = '') {
  const res = await gasJsonp({ action: 'timetable', sheet: tab, range });
  if (!res || res.error) throw new Error(res?.error || `${tab} を取得できませんでした`);
  return res; // 2次元配列(表示どおりの文字)
}

// 1クラスの表(見出し＋1〜7限)。決定版から読む
export async function fetchTimetableBlock(key) {
  const range = blockRangeOf(key);
  if (!range) throw new Error(`この授業の表が見つかりません: ${key}`);
  return fetchSheetTab('決定版', range);
}
