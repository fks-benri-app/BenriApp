// 予定表の「年間予定表」と「月のカレンダー」。PDF を、拡大・縮小しながら見せる。
import { useEffect, useMemo, useState } from 'react';
import PdfViewer from '../components/PdfViewer';
import { useAnnouncements } from '../lib/announce/announcements';
import { fileIdOf, localMaterialUrl, syncMaterials } from '../lib/material/sync';
import { fetchMaterialFromGas } from '../lib/material/gasFetch';
import { annualPdfOf, cachedAnnualBlob } from '../lib/material/annualPdf';
import { t } from '../lib/ui/text';
import RelinkNote from '../components/RelinkNote';

const MONTH_CLASS = '生徒会本部'; // 月のカレンダーを送るクラス
const monthOfTitle = (title) => { const m = /(\d{1,2})月予定表/.exec(String(title || '')); return m ? Number(m[1]) : null; };

// 生徒会本部の「◯月予定表」の投稿から、月ごとの PDF を取る(新しい投稿が先)。同じ月は最新だけ
export function monthlyPdfsOf(items) {
  const seen = new Set();
  const out = [];
  items.forEach((it) => {
    if (!String(it.courseFull || '').includes(MONTH_CLASS)) return;
    const month = monthOfTitle(it.title);
    if (!month || seen.has(month)) return;
    const pdf = (it.attachments || []).find((a) => a.type === 'drive');
    if (!pdf) return;
    seen.add(month);
    out.push({ month, pdf });
  });
  return out;
}

const selectStyle = { padding: '0.5em 0.9em', borderRadius: '999px', border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text-strong)', font: 'inherit' };
const noteStyle = { color: 'var(--text-muted)', textAlign: 'center', margin: '1em 0' };

export default function CalendarPdfPane({ view, studentId }) {
  const real = useAnnouncements(studentId);
  // お知らせと同じ一覧で資料を保存する(一覧が違うと、保存済みの資料を消してしまうため)
  useEffect(() => { syncMaterials(real.items); }, [real.items]);
  const months = useMemo(() => monthlyPdfsOf(real.items), [real.items]);
  const [monthIdx, setMonthIdx] = useState(0);
  const [annual, setAnnual] = useState({ status: 'loading', pdf: null, fileId: null });
  const [localUrl, setLocalUrl] = useState(null);

  useEffect(() => {
    if (view !== 'year') return undefined;
    let alive = true;
    annualPdfOf()
      .then((got) => { if (alive) setAnnual(got ? { status: 'ready', ...got } : { status: 'none', pdf: null, fileId: null }); })
      .catch(() => { if (alive) setAnnual({ status: 'failed', pdf: null, fileId: null }); });
    return () => { alive = false; };
  }, [view]);

  const pdf = view === 'year' ? annual.pdf : months[monthIdx]?.pdf;
  const [localFailed, setLocalFailed] = useState(false);
  useEffect(() => {
    // 端末に保存済みならそれを使う(オフラインでも開ける)。無ければ、その場で取る
    let alive = true;
    let made = null;
    setLocalUrl(null);
    setLocalFailed(false);
    if (!pdf) return undefined;
    (async () => {
      if (view === 'year') { // 年間予定表は、先に残した PDF を使う(無ければ取る)
        const blob = (await cachedAnnualBlob(annual.fileId)) || (await fetchMaterialFromGas(annual.fileId)).blob;
        made = URL.createObjectURL(blob);
        if (alive) setLocalUrl(made);
        return;
      }
      const local = await localMaterialUrl(pdf);
      if (local) { if (alive) setLocalUrl(local); return; }
      const f = await fetchMaterialFromGas(fileIdOf(pdf));
      made = URL.createObjectURL(f.blob);
      if (alive) setLocalUrl(made);
    })().catch((e) => { console.warn('PDF の取得に失敗:', e.message); if (alive) setLocalFailed(true); });
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [pdf?.url, annual.fileId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (view === 'year') {
    if (annual.status === 'loading') return <p style={noteStyle}>{t('calendar.pdfLoading')}</p>;
    if (annual.status !== 'ready') return annual.status === 'failed' ? <RelinkNote /> : <p style={noteStyle}>{t('calendar.pdfNone')}</p>;
  } else if (!months.length) {
    return <p style={noteStyle}>{t('calendar.pdfNone')}</p>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6em', flex: 1, minHeight: 0 }}>
      {view !== 'year' && (
        <select aria-label={t('calendar.monthPick')} value={monthIdx} onChange={(e) => setMonthIdx(Number(e.target.value))} style={selectStyle}>
          {months.map((m, i) => <option key={m.month} value={i}>{`${m.month}月`}</option>)}
        </select>
      )}
      {localFailed && <RelinkNote />}
      {localUrl ? <PdfViewer url={localUrl} /> : !localFailed && <p style={noteStyle}>{t('calendar.pdfLoading')}</p>}
    </div>
  );
}
