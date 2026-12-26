// 投稿が届かない・遅れる原因を調べる。GAS エディタで diagnoseDelivery を実行し、実行ログを見る(何も書き換えない)。
function diagnoseDelivery() {
  const url = fsDocUrl_('') + ':runQuery';
  const res = fsRequest_(url, 'post', { structuredQuery: {
    from: [{ collectionId: 'posts' }],
    orderBy: [{ field: { fieldPath: 'claimedAtMs' }, direction: 'DESCENDING' }],
    limit: 30,
  } });
  if (res.getResponseCode() !== 200) throw new Error('記録の取得失敗: ' + res.getContentText());
  const seqs = rtdbGet_('courseSeq') || {};
  const sec = function (a, b) { return a && b ? Math.round((b - a) / 1000) + '秒' : '-'; };
  JSON.parse(res.getContentText()).forEach(function (row) {
    if (!row.document) return;
    const key = row.document.name.split('/').pop();
    const f = row.document.fields;
    const claimed = Number(f.claimedAtMs.integerValue);
    const saved = f.savedAtMs ? Number(f.savedAtMs.integerValue) : 0;
    const sent = f.sentAtMs ? Number(f.sentAtMs.integerValue) : 0;
    const parts = key.split('.');
    const post = fsRequest_(fsDocUrl_('/courses/' + parts[0] + '/posts/' + encodeURIComponent(parts[2])), 'get');
    const code = post.getResponseCode();
    const pf = code === 200 ? JSON.parse(post.getContentText()).fields : null;
    const received = pf ? Date.parse(pf.receivedAt.timestampValue) : 0;
    const updated = pf ? Date.parse(pf.updatedAt.timestampValue) : 0;
    let verdict = '保存と時刻の更新は正常(遅れはアプリ側か、検知の遅れ)';
    if (code !== 200 && code !== 404) verdict = '投稿を読めません(' + code + ')';
    else if (!pf) verdict = saved ? '授業の投稿は無し(個人宛てなら正常)' : '★未保存(通知だけ届く状態)';
    else if (!(seqs[parts[0]] >= updated)) verdict = '★courseSeq が古い(アプリが最大6時間気づかない)';
    Logger.log([
      key,
      Utilities.formatDate(new Date(claimed), 'Asia/Tokyo', 'MM-dd HH:mm:ss'),
      '投稿→検知 ' + sec(received, claimed),
      '検知→保存 ' + sec(claimed, saved),
      '検知→通知 ' + sec(claimed, sent),
      verdict,
      f.saveError ? 'saveError=' + f.saveError.stringValue : '',
    ].join(' | '));
  });
}
