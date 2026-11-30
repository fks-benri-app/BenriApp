// 時間割のシートを読んで返す。タブ(シート)は許可した名前だけ。範囲を指定しなければ、タブ全体。
const TIMETABLE_TABS_ = ['決定版', '提案版', '臨時版A', '臨時版B', '臨時版C', '特曜日日程', '年間予定表', '時程テンプレート'];

function timetableResponse_(p) {
  let res;
  try {
    res = readTimetableSheet_(p.sheet || '決定版', p.range || '');
  } catch (e) {
    res = { error: String(e.message || e) };
  }
  return jsonpOut_(p.callback, res);
}

function readTimetableSheet_(tab, range) {
  if (TIMETABLE_TABS_.indexOf(tab) < 0) throw new Error('タブの名前が違います');
  if (range && !/^[A-Z]{1,2}\d{1,4}:[A-Z]{1,2}\d{1,4}$/.test(range)) throw new Error('範囲の形式が違います');
  const id = PropertiesService.getScriptProperties().getProperty('TIMETABLE_SHEET_ID');
  if (!id) throw new Error('時間割のシートが未設定です(スクリプトプロパティ TIMETABLE_SHEET_ID)');
  const sheet = SpreadsheetApp.openById(id).getSheetByName(tab);
  if (!sheet) throw new Error('タブが見つかりません: ' + tab);
  return (range ? sheet.getRange(range) : sheet.getDataRange()).getDisplayValues();
}
