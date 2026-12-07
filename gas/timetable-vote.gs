// 臨時版の投票と、修正・案の出し方。本人確認と登録者数はここで行い、シートへの書き込みは書き込み専用の GAS(gas-writer/)に任せる。
const VOTE_THRESHOLD_ = 3; // 確定に必要な票の数(固定)

function voteResponse_(p) {
  let res;
  try {
    res = castTimetableVote_(p);
  } catch (e) {
    res = { error: String(e.message || e) };
  }
  return jsonpOut_(p.callback, res);
}

// 提案版の行は、日付の代わりにこの値を入れる
const BASE_DATE_ = 'base';

// 送り主(学校のアカウント)を確かめる。投票権を外した人(スクリプトプロパティ VOTE_BLOCKED の、カンマ区切りの番号)は除く
function voterOf_() {
  // appscript.json: 実行は利用者・ドメイン内のみ
  const info = parseStudentId_(Session.getActiveUser().getEmail());
  if (!info) throw new Error('学校のアカウントではありません');
  const blocked = (PropertiesService.getScriptProperties().getProperty('VOTE_BLOCKED') || '').split(',').map((x) => x.trim());
  if (blocked.indexOf(info.studentId) >= 0) throw new Error('この端末からは投票できません');
  return { me: info.studentId };
}

function castTimetableVote_(p) {
  const { me } = voterOf_();
  const candidate = JSON.stringify(JSON.parse(p.candidate)); // 形をそろえて比べる
  if (p.date !== BASE_DATE_) return writerCall_('vote', { me, date: p.date, key: p.key, candidate, threshold: VOTE_THRESHOLD_ });
  // 提案版への投票: 閾値に届いたら、決定版へ上書きするので、表の範囲と中身も渡す
  const block = JSON.parse(candidate);
  if (!Array.isArray(block) || block.length !== 8 || block.some((r) => !Array.isArray(r) || r.length !== 7)) throw new Error('提案の形が違います');
  return writerCall_('vote', { me, date: p.date, key: p.key, candidate, threshold: VOTE_THRESHOLD_, range: blockRangeOfKey_(p.key), block });
}

// 修正の案(提案版: クラス1つ分のブロック)と、授業変更の案(臨時版: 1つの変更につき最大3つ)を出す。同じ案は1つにまとめる
function proposeResponse_(p) {
  let res;
  try {
    res = saveProposal_(p);
  } catch (e) {
    res = { error: String(e.message || e) };
  }
  return jsonpOut_(p.callback, res);
}

function saveProposal_(p) {
  const { me } = voterOf_();
  const key = p.key;
  const candidate = JSON.stringify(JSON.parse(p.candidate));
  if (p.date !== BASE_DATE_) return writerCall_('propose', { me, date: p.date, key, candidate });
  // 修正は、決定版と同じ表の形(クラス1つ分)で、提案版の同じ場所に書く
  const block = JSON.parse(candidate);
  if (!Array.isArray(block) || block.length !== 8 || block.some((r) => !Array.isArray(r) || r.length !== 7)) throw new Error('提案の形が違います');
  return writerCall_('propose', { me, date: p.date, key, candidate, range: blockRangeOfKey_(key), block });
}

// 書き込み専用の GAS(ボットのアカウントの持ち物)を呼ぶ。合言葉は、この GAS のスクリプトプロパティだけに置く
function writerCall_(op, args) {
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperty('WRITER_URL');
  const secret = props.getProperty('WRITER_SECRET');
  if (!url || !secret) throw new Error('書き込みの設定がありません(WRITER_URL / WRITER_SECRET)');
  // 書き込みの後は、読み取りの覚えを全部無効にする(書けたかどうかに関わらず、版番号を進める)
  const isRead = op === 'read' || op === 'readMany';
  try {
    const res = JSON.parse(UrlFetchApp.fetch(url, { method: 'post', contentType: 'text/plain', payload: JSON.stringify({ secret, op, args }), muteHttpExceptions: true }).getContentText());
    if (res.error) throw new Error(res.error);
    return res;
  } finally {
    if (!isRead) CacheService.getScriptCache().put(TT_VER_, String(Date.now()), TT_CACHE_SEC);
  }
}

// 時間割の読み取りを、書き込みの版番号で覚える(書き込みで版が変わると、古い覚えは使われない)
const TT_VER_ = 'tt:ver';
const TT_CACHE_SEC = 300; // 覚える時間(秒)。書き込みでは、この前でも無効になる
function cachedRead_(op, args) {
  const cache = CacheService.getScriptCache();
  const ver = cache.get(TT_VER_) || '0';
  const id = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, op + JSON.stringify(args)));
  const key = 'tt:' + ver + ':' + id; // 鍵は250字まで
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const res = writerCall_(op, args);
  const text = JSON.stringify(res);
  if (text.length < 95000) cache.put(key, text, TT_CACHE_SEC); // 1つの値は100KBまで
  return res;
}
