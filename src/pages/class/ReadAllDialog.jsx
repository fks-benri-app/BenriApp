// 一斉既読の確認ダイアログ。
import { t } from '../../lib/ui/text';
import React from 'react';
import ModalDialog, { DialogButton } from '../../components/ModalDialog';

// 一斉既読の確認(ブラウザの確認ダイアログは、タイトルがサイトのURLになって変えられないため、アプリ内の画面で出す)
export default function ReadAllDialog({ unreadCount, onCancel, onConfirm }) {
  return (
    <ModalDialog
      onClose={onCancel}
      title={t('class.readAllTitle')}
      description={t('class.readAllBody', { n: unreadCount })}
      actions={(
        <>
          <DialogButton onClick={onCancel}>{t('common.cancel')}</DialogButton>
          <DialogButton primary onClick={onConfirm}>{t('class.readAllButton')}</DialogButton>
        </>
      )}
    />
  );
}
