// アプリが新しい版になった最初の起動で、その版の変更点を1回だけ出すダイアログ。
import { useState } from 'react';
import pkg from '../../package.json';
import history from '../data/versionHistory.json';
import { peekLive, rememberValue } from '../lib/data/liveStore';
import { DIALOG_FONT, DialogButton } from './ModalDialog';
import { t } from '../lib/ui/text';

const SEEN_KEY = 'seenVersion';

export default function UpdateNotice() {
  const entry = history.find((h) => h.version === pkg.version);
  const [open, setOpen] = useState(() => !!entry && peekLive(SEEN_KEY) !== pkg.version);
  if (!open) return null;
  const close = () => { rememberValue(SEEN_KEY, pkg.version); setOpen(false); };
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.5em', background: 'rgba(0,0,0,0.35)', boxSizing: 'border-box' }}>
      <div role="dialog" aria-modal="true" style={{ width: '100%', maxWidth: '360px', maxHeight: '80vh', display: 'flex', flexDirection: 'column', background: 'var(--surface)', borderRadius: '18px', padding: '1.4em 1.4em 1em', boxSizing: 'border-box', fontFamily: DIALOG_FONT, color: 'var(--text-body)' }}>
        <div style={{ fontSize: '1.2em', fontWeight: 700, color: 'var(--text-strong)', marginBottom: '0.6em' }}>{t('updateNotice.title', { version: pkg.version })}</div>
        <ul style={{ margin: 0, padding: 0, listStyle: 'none', overflowY: 'auto', minHeight: 0 }}>
          {entry.notes.map((n) => (
            <li key={n} style={{ lineHeight: 1.6, padding: '0.35em 0' }}>・{n}</li>
          ))}
        </ul>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.8em' }}>
          <DialogButton primary onClick={close}>{t('updateNotice.close')}</DialogButton>
        </div>
      </div>
    </div>
  );
}
