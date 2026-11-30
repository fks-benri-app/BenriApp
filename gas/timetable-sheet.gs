// 時間割のシートから、クラスの表の範囲を読んで返す(アプリは範囲を計算して送る)。
function timetableResponse_(p) {
  let res;
  try {
    res = readTimetableBlock_(p.range);
  } catch (e) {
    res = { error: String(e.message || e) };
  }
  return jsonpOut_(p.callback, res);
}

function readTimetableBlock_(range) {
  if (!/^[A-Z]{1,2}\d{1,4}:[A-Z]{1,2}\d{1,4}$/.test(range || '')) throw new Error('範囲の形式が違います');
  const id = PropertiesService.getScriptProperties().getProperty('TIMETABLE_SHEET_ID');
  if (!id) throw new Error('時間割のシートが未設定です(スクリプトプロパティ TIMETABLE_SHEET_ID)');
  return SpreadsheetApp.openById(id).getSheets()[0].getRange(range).getDisplayValues(); // シートの1枚目。名前で選ぶなら変える
}
