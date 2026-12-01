// 時間割のシートのタブを、GAS 経由で読む。範囲を省くと、タブ全体。
import { gasJsonp } from '../material/gasFetch';
import { blockRangeOf } from './sheetLayout';
import { WEEKDAYS, PERIODS, cellValue } from './ownTimetable';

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

// 授業表(曜日×限)を、決定版の形(見出し＋1〜7限、名前だけ)にする
export function blockFromTable(table) {
  const head = ['', ...WEEKDAYS, '特'];
  return [head, ...PERIODS.map((p) => [String(p), ...[...WEEKDAYS, '特'].map((w) => cellValue(table?.[w]?.[p]).name)])];
}

// 決定版の表がまだ空のときだけ、書き込む(GAS が空かどうかを確かめる)
export async function initBaseTimetable(key, table) {
  const range = blockRangeOf(key);
  if (!range) throw new Error(`この授業の表が見つかりません: ${key}`);
  const res = await gasJsonp({ action: 'initBase', key, range, candidate: JSON.stringify(blockFromTable(table)) });
  if (!res || res.error) throw new Error(res?.error || '表を保存できませんでした');
  return res;
}
