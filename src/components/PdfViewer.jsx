// PDF を1ページずつ描いて表示する。拡大・縮小はボタンで(pdf.js は開くときだけ読む)。
import { useEffect, useRef, useState } from 'react';
import Icon from './Icon';
import { loadPdfjs } from '../lib/pdf/pdfjs';
import { t } from '../lib/ui/text';

const ZOOMS = [1, 1.5, 2]; // 幅に対する倍率。大きすぎると描画が重くなるので、上限を2にする
const MAX_DPR = 2;

const zoomButton = {
  width: '2.4em', height: '2.4em', borderRadius: '999px', border: '1px solid var(--line)', background: 'var(--surface)',
  color: 'var(--text-strong)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
};

export default function PdfViewer({ url }) {
  const box = useRef(null);
  const host = useRef(null);
  const [width, setWidth] = useState(0);
  const [doc, setDoc] = useState(null);
  const [failed, setFailed] = useState(false);
  const [zoomIdx, setZoomIdx] = useState(0);

  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let alive = true;
    let loaded = null;
    setDoc(null);
    setFailed(false);
    (async () => {
      try {
        const pdfjs = await loadPdfjs();
        const data = await (await fetch(url)).arrayBuffer();
        loaded = await pdfjs.getDocument({ data }).promise;
        if (alive) setDoc(loaded);
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => { alive = false; loaded?.destroy(); };
  }, [url]);

  useEffect(() => {
    if (!doc || !width || !host.current) return undefined;
    let alive = true;
    const el = host.current;
    el.innerHTML = '';
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    (async () => {
      for (let i = 1; i <= doc.numPages && alive; i++) {
        const page = await doc.getPage(i);
        const base = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: (width / base.width) * ZOOMS[zoomIdx] * dpr });
        const canvas = document.createElement('canvas');
        canvas.width = vp.width;
        canvas.height = vp.height;
        canvas.style.width = `${vp.width / dpr}px`;
        canvas.style.height = `${vp.height / dpr}px`;
        canvas.style.display = 'block';
        canvas.style.margin = '0 auto 8px';
        if (!alive) break;
        el.appendChild(canvas);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      }
    })().catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [doc, width, zoomIdx]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5em', flex: 1, minHeight: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6em' }}>
        <button type="button" aria-label={t('calendar.zoomOut')} disabled={zoomIdx === 0} onClick={() => setZoomIdx((i) => Math.max(0, i - 1))} style={{ ...zoomButton, opacity: zoomIdx === 0 ? 0.35 : 1 }}>
          <Icon name="zoomOut" size={20} />
        </button>
        <button type="button" aria-label={t('calendar.zoomIn')} disabled={zoomIdx === ZOOMS.length - 1} onClick={() => setZoomIdx((i) => Math.min(ZOOMS.length - 1, i + 1))} style={{ ...zoomButton, opacity: zoomIdx === ZOOMS.length - 1 ? 0.35 : 1 }}>
          <Icon name="zoomIn" size={20} />
        </button>
      </div>
      <div ref={box} style={{ flex: 1, minHeight: 0, overflow: 'auto', background: 'var(--surface)', borderRadius: '14px', padding: '8px 0' }}>
        {failed && (
          <div style={{ textAlign: 'center', margin: '1em 0', display: 'flex', flexDirection: 'column', gap: '0.6em', alignItems: 'center' }}>
            <p style={{ color: 'var(--text-muted)', margin: 0 }}>{t('calendar.pdfFailed')}</p>
            <button type="button" onClick={() => window.open(url, '_blank')} style={{ ...zoomButton, width: 'auto', padding: '0 1em', height: '2.2em' }}>{t('calendar.openOutside')}</button>
          </div>
        )}
        {!failed && !doc && <p style={{ color: 'var(--text-muted)', textAlign: 'center', margin: '1em 0' }}>{t('calendar.pdfLoading')}</p>}
        <div ref={host} />
      </div>
    </div>
  );
}
