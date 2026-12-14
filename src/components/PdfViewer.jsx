// PDF か画像を表示する。指のピンチ・移動と、ボタンで拡大・縮小できる(react-zoom-pan-pinch)。
import { useEffect, useRef, useState } from 'react';
import { TransformComponent, TransformWrapper } from 'react-zoom-pan-pinch';
import Icon from './Icon';
import { loadPdfjs } from '../lib/pdf/pdfjs';
import { t } from '../lib/ui/text';

const MAX_SCALE = 5; // 幅に合わせた大きさから、最大 5 倍まで
const MAX_DPR = 2;
const MAX_CANVAS_W = 2400; // 描く幅の上限(大きすぎるとスマホで描けない)
const MAX_CANVAS_AREA = 4000000; // 描く面積の上限(約400万px)。年間予定表のような大きな1枚を最大倍率で描くと、性能の低い端末で固まる・落ちる

const zoomButton = {
  width: '2.4em', height: '2.4em', borderRadius: '999px', border: '1px solid var(--line)', background: 'var(--surface)',
  color: 'var(--text-strong)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
};

export default function PdfViewer({ url }) {
  const [box, setBox] = useState(null); // 描画の幅を測る要素
  const host = useRef(null);
  const tw = useRef(null); // 拡大・移動の操作(縦の真ん中に寄せるのに使う)
  const [width, setWidth] = useState(0);
  const [doc, setDoc] = useState(null);
  const [image, setImage] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!box) return undefined;
    const ro = new ResizeObserver(() => setWidth((w) => (Math.abs(w - box.clientWidth) < 8 ? w : box.clientWidth))); // 微小な変化で全ページを描き直さない
    ro.observe(box);
    setWidth(box.clientWidth);
    return () => ro.disconnect();
  }, [box]);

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

  // 最大倍率で一度だけ描く。拡大・縮小は、表示の変換だけで行う(描き直さない)
  useEffect(() => {
    if (!doc || !width || !host.current) return undefined;
    let alive = true;
    let task = null;
    const el = host.current;
    el.innerHTML = '';
    const center = () => {
      const content = el.parentElement;
      const boxH = box.clientHeight;
      const y = -Math.max(0, (content.offsetHeight - boxH) / 2); // 内容の縦の真ん中を、画面の縦の真ん中に合わせる
      tw.current?.setTransform(0, y, 1, 0);
    };
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    (async () => {
      for (let i = 1; i <= doc.numPages && alive; i++) {
        const page = await doc.getPage(i);
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min((width / base.width) * MAX_SCALE * dpr, MAX_CANVAS_W / base.width, Math.sqrt(MAX_CANVAS_AREA / (base.width * base.height)));
        const vp = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = vp.width;
        canvas.height = vp.height;
        canvas.style.width = '100%';
        canvas.style.display = 'block';
        canvas.style.marginBottom = '8px';
        if (!alive) break;
        el.appendChild(canvas);
        task = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
        await task.promise;
        if (i === 1) center();
        await new Promise((r) => setTimeout(r, 0)); // ページの合間に操作を受け付ける
      }
    })().catch((e) => { if (alive && e?.name !== 'RenderingCancelledException') setFailed(true); });
    return () => { alive = false; task?.cancel(); };
  }, [doc, width, box]);

  return (
    <TransformWrapper ref={tw} minScale={1} maxScale={MAX_SCALE} doubleClick={{ disabled: true }}>
      {({ zoomIn, zoomOut }) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5em', height: '85dvh' }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6em' }}>
            <button type="button" aria-label={t('calendar.zoomOut')} onClick={() => zoomOut()} style={zoomButton}>
              <Icon name="zoomOut" size={20} />
            </button>
            <button type="button" aria-label={t('calendar.zoomIn')} onClick={() => zoomIn()} style={zoomButton}>
              <Icon name="zoomIn" size={20} />
            </button>
          </div>
          <div ref={setBox} style={{ flex: 1, minHeight: 0, overflow: 'hidden', background: 'var(--surface)', borderRadius: '14px' }}>
            <TransformComponent wrapperStyle={{ width: '100%', height: '100%' }} contentStyle={{ width: '100%' }}>
              {failed && (
                <div style={{ textAlign: 'center', margin: '1em 0', display: 'flex', flexDirection: 'column', gap: '0.6em', alignItems: 'center' }}>
                  <p style={{ color: 'var(--text-muted)', margin: 0 }}>{t('calendar.pdfFailed')}</p>
                  <button type="button" onClick={() => window.open(url, '_blank')} style={{ ...zoomButton, width: 'auto', padding: '0 1em', height: '2.2em' }}>{t('calendar.openOutside')}</button>
                </div>
              )}
              {!failed && !doc && !image && <p style={{ color: 'var(--text-muted)', textAlign: 'center', margin: '1em 0' }}>{t('calendar.pdfLoading')}</p>}
              {image && <img src={url} alt="" draggable={false} style={{ display: 'block', width: '100%' }} />}
              <div ref={host} />
            </TransformComponent>
          </div>
        </div>
      )}
    </TransformWrapper>
  );
}
