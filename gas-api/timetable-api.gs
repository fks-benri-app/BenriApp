// 予定表の読み取り専用の GAS(匿名で公開)。アプリのログインの証明(Firebase の ID トークン)を Google に確かめてもらい、生徒だけに表を返す。
// 別のプロジェクトに置き、「次のユーザーとして実行: 自分」「アクセスできるユーザー: 全員(匿名を含む)」で公開する。
// スクリプトプロパティ: WRITER_URL(書き込み用 GAS の URL)、WRITER_SECRET(書き込み用と同じ合言葉)、FIREBASE_API_KEY(アプリの apiKey。公開してよい値)
const TT_TABS_ = ['決定版', '提案版', '臨時版', '特曜日日程', '年間予定表', '時程テンプレート'];
const TT_RANGE_RE_ = /^[A-Z]{1,2}\d{1,4}:[A-Z]{1,2}\d{1,4}$/;

function doGet(e) {
  const p = (e && e.parameter) || {};
  let res;
  try {
    if (!studentOfToken_(p.idToken)) throw new Error('ログインを確かめられませんでした');
    if (p.action === 'timetable') {
      const read = checkReads_([{ tab: p.sheet || '決定版', range: p.range || '' }])[0];
      res = writerRead_('read', read).values;
    } else if (p.action === 'timetableMany') {
      res = writerRead_('readMany', { reads: checkReads_(JSON.parse(p.reads || '[]')), fresh: p.fresh === '1' }).values;
    } else {
      throw new Error('操作が違います');
    }
  } catch (err) {
    res = { error: String(err.message || err) };
  }
  return jsonpOut_(p.callback, res);
}

// 読む指定の形と、許可したタブ・範囲だけを通す
function checkReads_(reads) {
  if (!Array.isArray(reads) || reads.length > 10) throw new Error('読む指定の形が違います');
  reads.forEach((r) => {
    if (TT_TABS_.indexOf(r.tab) < 0) throw new Error('タブの名前が違います');
    if (r.range && !TT_RANGE_RE_.test(r.range)) throw new Error('範囲の形式が違います');
  });
  return reads;
}

// Firebase の ID トークンを Google に確かめてもらう。確かめられたら、生徒の ID を返す(違えば null)
function studentOfToken_(idToken) {
  if (!idToken) return null;
  const key = PropertiesService.getScriptProperties().getProperty('FIREBASE_API_KEY');
  const r = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(key), {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ idToken: idToken }),
    muteHttpExceptions: true,
  });
  if (r.getResponseCode() !== 200) return null;
  return studentIdOf_(JSON.parse(r.getContentText()));
}

// 確かめの結果から生徒の ID を取る。アプリのログインの uid は生徒の ID(6桁)なので、それ以外は通さない
function studentIdOf_(lookup) {
  const id = lookup && lookup.users && lookup.users[0] && lookup.users[0].localId;
  return /^\d{6}$/.test(id || '') ? id : null;
}

// 書き込み用 GAS の読み取りを呼ぶ(合言葉つき)
function writerRead_(op, args) {
  const props = PropertiesService.getScriptProperties();
  const res = JSON.parse(UrlFetchApp.fetch(props.getProperty('WRITER_URL'), {
    method: 'post',
    contentType: 'text/plain',
    payload: JSON.stringify({ secret: props.getProperty('WRITER_SECRET'), op: op, args: args }),
    muteHttpExceptions: true,
  }).getContentText());
  if (res.error) throw new Error(res.error);
  return res;
}

// コールバック名は英数字だけ通す(JSONP の注入を防ぐ)
function jsonpOut_(cb, data) {
  const body = JSON.stringify(data);
  if (cb && /^[\w$]+$/.test(cb)) return ContentService.createTextOutput(cb + '(' + body + ')').setMimeType(ContentService.MimeType.JAVASCRIPT);
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}

// 確かめ用。GAS のエディタで1回実行する。どれかが違えば例外になる
function selfCheck_() {
  if (studentIdOf_({ users: [{ localId: '241234' }] }) !== '241234') throw new Error('生徒の ID の判定が違う');
  if (studentIdOf_({ users: [{ localId: 'abc' }] }) !== null) throw new Error('数字でない ID を通した');
  if (studentIdOf_({}) !== null) throw new Error('空を通した');
  if (checkReads_([{ tab: '決定版', range: 'I1:O8' }]).length !== 1) throw new Error('正しい読みを弾いた');
  let rejected = false;
  try { checkReads_([{ tab: '設定' }]); } catch (e) { rejected = true; }
  if (!rejected) throw new Error('許可しないタブを通した');
}
