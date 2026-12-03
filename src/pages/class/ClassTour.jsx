// 登録のあとに一度だけ出す案内。お知らせ画面の要所を光らせて、順に説明する。
import React, { useEffect, useLayoutEffect, useState } from 'react';
import { t } from '../../lib/ui/text';

const findTarget = (name) => document.querySelector(`[data-tour="${name}"]`);

export default function ClassTour({ onDone }) {
  const steps = t('tour.steps');
  const [idx, setIdx] = useState(0);
  const [rect, setRect] = useState(null);
  const step = steps[idx];

  // 画面にない要素の説明は飛ばし、ある要素は見える位置に寄せて場所を測る
  useLayoutEffect(() => {
    if (!step) return undefined;
    const el = findTarget(step.target);
    if (!el) { setIdx((i) => i + 1); return undefined; }
    el.scrollIntoView({ block: 'nearest' });
    const measure = () => setRect(el.getBoundingClientRect());
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [idx]);

  useEffect(() => { if (!step) onDone(); }, [idx]);

  // 誘導の説明は、押されたら次へ進む(押した操作そのものは、いつもどおり動く)
  useEffect(() => {
    if (!step || !step.wait) return undefined;
    const el = findTarget(step.target);
    if (!el) return undefined;
    const onClick = (e) => { if (el.contains(e.target)) setTimeout(() => setIdx((i) => i + 1), 300); };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [idx]);

  if (!step || !rect) return null;
  const last = idx === steps.length - 1;
  const up = rect.top > 140; // 上に余裕があるときは、矢印を上から指す
  return (
    <>
      <div aria-hidden="true" style={{ position: 'fixed', left: rect.left - 6, top: rect.top - 6, width: rect.width + 12, height: rect.height + 12, borderRadius: 14, boxShadow: '0 0 0 9999px var(--overlay)', pointerEvents: 'none', zIndex: 40, transition: 'all 0.2s var(--motion-ease)' }} />
      <div aria-hidden="true" style={{ position: 'fixed', left: rect.left + rect.width / 2 - 10, top: up ? rect.top - 34 : rect.bottom + 8, fontSize: 22, lineHeight: 1, color: 'var(--on-accent)', pointerEvents: 'none', zIndex: 41 }}>{up ? '↓' : '↑'}</div>
      <div role="dialog" aria-label={t('tour.label')} style={{ position: 'fixed', left: 16, right: 16, bottom: 'calc(env(safe-area-inset-bottom, 0px) + 84px)', zIndex: 42, maxWidth: 420, margin: '0 auto', background: 'var(--surface)', color: 'var(--text-strong)', borderRadius: 16, padding: '16px 18px', boxShadow: 'var(--shadow-menu)', boxSizing: 'border-box' }}>
        <div style={{ fontSize: '0.857em', color: 'var(--text-muted)', fontWeight: 600 }}>{t('tour.count', { n: idx + 1, total: steps.length })}</div>
        <div style={{ marginTop: 6, lineHeight: 1.6 }}>{step.body}</div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, gap: 8 }}>
          <button type="button" onClick={onDone} style={{ border: 'none', background: 'transparent', color: 'var(--text-muted)', fontSize: 'inherit', cursor: 'pointer', padding: '8px 4px' }}>{t('tour.skip')}</button>
          <button type="button" onClick={() => (last ? onDone() : setIdx((i) => i + 1))} style={{ border: 'none', borderRadius: 999, padding: '0.6em 1.4em', background: 'var(--accent)', color: 'var(--on-accent)', fontWeight: 600, fontSize: 'inherit', cursor: 'pointer' }}>{last ? t('tour.done') : t('tour.next')}</button>
        </div>
      </div>
    </>
  );
}
