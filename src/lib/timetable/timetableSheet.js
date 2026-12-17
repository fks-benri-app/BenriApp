// 時間割のシートのタブを、GAS 経由で読む。範囲を省くと、タブ全体。
import { gasJsonp } from '../material/gasFetch';
import { auth } from '../data/firebase';
import { timetableApiUrl } from '../../config';
import { blockRangeOf } from './sheetLayout';
import { WEEKDAYS, PERIODS, cellValue } from './ownTimetable';

// 読み取りは専用の GAS へ。ログインの証明(ID トークン)を付けて呼ぶ(Cookie を使わない)
async function timetableRead(params) {
  const user = auth.currentUser;
  const idToken = user ? await user.getIdToken().catch(() => '') : '';
  return gasJsonp({ ...params, idToken: idToken || '' }, timetableApiUrl());
}

export async function fetchSheetTab(tab, range = '') {
  const res = await timetableRead({ action: 'timetable', sheet: tab, range });
  if (!res || res.error) throw new Error(res?.error || `${tab} を取得できませんでした`);
  return res; // 2次元配列(表示どおりの文字)
}

// 表の6つ(決定版の1クラス・年間・特曜日・時程テンプレート・臨時版・提案版の1クラス)を、1回の要求で読む
export async function fetchTimetableSheets(key, fresh = false) { // fresh: 更新ボタン。GAS の保持を通さず、シートから読む
  const range = blockRangeOf(key);
  if (!range) throw new Error(`この授業の表が見つかりません: ${key}`);
  // 年間予定表は A〜G 列・1年分だけ読む。タブ全体だと、遠くのセルに値や書式があるだけで応答が巨大になり、解析と端末への保存で固まる
  const reads = [{ tab: '決定版', range }, { tab: '年間予定表', range: 'A1:G800' }, { tab: '特曜日日程' }, { tab: '時程テンプレート' }, { tab: '臨時版' }, { tab: '提案版', range }];
  const res = await timetableRead({ action: 'timetableMany', reads: JSON.stringify(reads), fresh: fresh ? 1 : 0 });
  if (!res || res.error || !Array.isArray(res)) throw new Error(res?.error || '時間割を取得できませんでした');
  return res;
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
  return initBaseBlock(key, blockFromTable(table));
}

// 決定版の形(見出し＋1〜7限)のまま、空の表に書く。空でなければ GAS は書かない(何度送っても同じ)
export async function initBaseBlock(key, block) {
  const range = blockRangeOf(key);
  if (!range) throw new Error(`この授業の表が見つかりません: ${key}`);
  const res = await gasJsonp({ action: 'initBase', key, range, candidate: JSON.stringify(block) });
  if (!res || res.error) throw new Error(res?.error || '表を保存できませんでした');
  return res;
}
