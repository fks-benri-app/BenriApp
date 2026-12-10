// PDF か画像を表示する。指の拡大・縮小と、ボタンで、幅に合わせた大きさから拡大できる。
import { useEffect, useRef, useState } from 'react';
import Icon from './Icon';
import { loadPdfjs } from '../lib/pdf/pdfjs';
import { t } from '../lib/ui/text';

const MIN_SCALE = 1; // 幅に合わせた大きさ
const MAX_SCALE = 3; // 大きすぎると描画が重くなるので、上限を3にする
const STEP = 1.5; // ボタン1回の倍率
const MAX_DPR = 2;
const clamp = (v) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, v));

const zoomButton = {
  width: '2.4em', height: '2.4em', borderRadius: '999px', border: '1px solid var(--line)', background: 'var(--surface)',
  color: 'var(--text-strong)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
};

const dist = (e) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);

export default function PdfViewer({ url }) {
  const box = useRef(null);
  const host = useRef(null);
  const pinch = useRef(null); // 指で拡大・縮小している間の { d0, s0, r }
  const [width, setWidth] = useState(0);
  const [doc, setDoc] = useState(null);
  const [image, setImage] = useState(false);
  const [failed, setFailed] = useState(false);
  const [scale, setScale] = useState(MIN_SCALE);
  const [ratio, setRatio] = useState(1); // 指の動きの途中の見た目(離すと scale に入る)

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
    setImage(false);
    setFailed(false);
    (async () => {
      try {
        const data = await (await fetch(url)).arrayBuffer();
        // PDF でなければ画像として出す
        if (new TextDecoder().decode(data.slice(0, 4)) !== '%PDF') { if (alive) setImage(true); return; }
        const pdfjs = await loadPdfjs();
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
        const vp = page.getViewport({ scale: (width / base.width) * scale * dpr });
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
  }, [doc, width, scale]);

  function onTouchStart(e) {
    if (e.touches.length === 2) pinch.current = { d0: dist(e), s0: scale, r: 1 };
  }
  function onTouchMove(e) {
    const p = pinch.current;
    if (!p || e.touches.length !== 2) return;
    p.r = clamp(p.s0 * dist(e) / p.d0) / p.s0;
    setRatio(p.r);
  }
  function onTouchEnd() {
    const p = pinch.current;
    if (!p) return;
    pinch.current = null;
    setScale(clamp(p.s0 * p.r));
    setRatio(1);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5em', flex: 1, minHeight: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6em' }}>
        <button type="button" aria-label={t('calendar.zoomOut')} disabled={scale <= MIN_SCALE} onClick={() => setScale((s) => clamp(s / STEP))} style={{ ...zoomButton, opacity: scale <= MIN_SCALE ? 0.35 : 1 }}>
          <Icon name="zoomOut" size={20} />
        </button>
        <button type="button" aria-label={t('calendar.zoomIn')} disabled={scale >= MAX_SCALE} onClick={() => setScale((s) => clamp(s * STEP))} style={{ ...zoomButton, opacity: scale >= MAX_SCALE ? 0.35 : 1 }}>
          <Icon name="zoomIn" size={20} />
        </button>
      </div>
      <div
        ref={box}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
        style={{ flex: 1, minHeight: 0, overflow: 'auto', background: 'var(--surface)', borderRadius: '14px', padding: '8px 0', touchAction: 'pan-x pan-y' }}
      >
        {failed && (
          <div style={{ textAlign: 'center', margin: '1em 0', display: 'flex', flexDirection: 'column', gap: '0.6em', alignItems: 'center' }}>
            <p style={{ color: 'var(--text-muted)', margin: 0 }}>{t('calendar.pdfFailed')}</p>
            <button type="button" onClick={() => window.open(url, '_blank')} style={{ ...zoomButton, width: 'auto', padding: '0 1em', height: '2.2em' }}>{t('calendar.openOutside')}</button>
          </div>
        )}
        {!failed && !doc && !image && <p style={{ color: 'var(--text-muted)', textAlign: 'center', margin: '1em 0' }}>{t('calendar.pdfLoading')}</p>}
        <div style={{ transform: `scale(${ratio})`, transformOrigin: 'top center' }}>
          {image && <img src={url} alt="" draggable={false} style={{ display: 'block', margin: '0 auto', width: `${scale * 100}%` }} />}
          <div ref={host} />
        </div>
      </div>
    </div>
  );
}
