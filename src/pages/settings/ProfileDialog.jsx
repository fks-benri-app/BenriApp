// 名前のカードを押したときの設定(アイコン画像・講座・選択教科)。ダイアログは共通の見た目。
import { t } from '../../lib/ui/text';
import React, { useEffect, useRef, useState } from 'react';
import ModalDialog, { DialogButton } from '../../components/ModalDialog';
import { canChooseCourse, clearAvatar, courseLettersFor, cropToAvatar, electiveGroupsOf, gradeOf, saveAvatar, saveProfile } from '../../lib/profile/profile';
import AvatarCropper from './AvatarCropper';
import Checkbox from '../../components/Checkbox';
import FilterSelect from '../class/FilterSelect';
import { courseTheme } from '../../lib/ui/courseTheme';

const chip = (on) => ({
  padding: '0.5em 0.9em', borderRadius: '999px', border: on ? 'none' : '1px solid var(--line)', fontFamily: 'inherit',
  fontSize: '0.95em', fontWeight: 600, cursor: 'pointer', background: on ? 'var(--ink)' : 'transparent', color: on ? 'var(--on-ink)' : 'var(--text-strong)',
});

export default function ProfileDialog({ studentId, profile, avatar, onAvatarChange, onClose }) {
  const [draftCourse, setDraftCourse] = useState(profile.courseLetter || '');
  const [draftSubjects, setDraftSubjects] = useState(profile.electiveSubjects || []);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  // 切り抜き中の写真(選んだ直後から、決定か戻るまで)
  const [crop, setCrop] = useState(null); // { src, zoom, area }
  const fileRef = useRef(null);
  const showCourse = canChooseCourse(studentId);

  // 写真の一時のURL。使い終わったら(次に選んだとき・閉じたとき)解放する
  const srcRef = useRef(null);
  const releaseSrc = () => {
    if (srcRef.current) URL.revokeObjectURL(srcRef.current);
    srcRef.current = null;
  };
  useEffect(() => releaseSrc, []);

  function pickImage(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setNote('');
    releaseSrc();
    srcRef.current = URL.createObjectURL(file);
    setCrop({ src: srcRef.current, zoom: 1, area: null });
  }

  function cancelCrop() {
    releaseSrc();
    setCrop(null);
  }

  async function applyCrop() {
    if (!crop || !crop.area) return;
    try {
      const dataUrl = await cropToAvatar(crop.src, crop.area);
      saveAvatar(studentId, dataUrl);
      onAvatarChange(dataUrl);
      cancelCrop();
    } catch {
      setNote(t('profile.imageError'));
    }
  }

  function removeImage() {
    clearAvatar(studentId);
    onAvatarChange('');
  }

  // 群ごとに選べる数(pick)に達していたら、ほかは選べない(外してから選び直す)
  const fullIn = (g) => draftSubjects.filter((x) => g.subjects.includes(x)).length >= g.pick;
  function toggleSubject(name, g) {
    setDraftSubjects((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : g.subjects.filter((x) => prev.includes(x)).length < g.pick ? [...prev, name] : prev));
  }

  async function save() {
    // 変わった項目だけ書く(変わっていなければ、書かずに閉じる)
    const course = showCourse && draftCourse !== (profile.courseLetter || '') ? draftCourse : undefined;
    const subjectsChanged = draftSubjects.length !== profile.electiveSubjects.length
      || draftSubjects.some((x) => !profile.electiveSubjects.includes(x));
    if (course === undefined && !subjectsChanged) { onClose(); return; }
    setBusy(true);
    setNote('');
    try {
      await saveProfile(studentId, { courseLetter: course, electiveSubjects: subjectsChanged ? draftSubjects : undefined });
      onClose();
    } catch (e) {
      console.error(e);
      setNote(e && e.code === 'permission-denied'
        ? t('profile.deniedSave')
        : t('profile.saveError'));
      setBusy(false);
    }
  }

  // 切り抜き中は、切り抜きの画面だけを出す
  if (crop) {
    return (
      <ModalDialog
        onClose={cancelCrop}
        title={t('profile.photoTitle')}
        description={t('profile.photoBody')}
        actions={(
          <>
            <DialogButton onClick={cancelCrop}>{t('common.back')}</DialogButton>
            <DialogButton primary onClick={applyCrop} disabled={!crop.area}>{t('profile.ok')}</DialogButton>
          </>
        )}
      >
        <AvatarCropper
          src={crop.src}
          zoom={crop.zoom}
          setZoom={(zoom) => setCrop((c) => ({ ...c, zoom }))}
          onAreaChange={(area) => setCrop((c) => ({ ...c, area }))}
        />
        {note && <div style={{ fontSize: '0.857em', color: 'var(--text-strong)', marginTop: '0.6em' }}>{note}</div>}
      </ModalDialog>
    );
  }

  return (
    <ModalDialog
      onClose={busy ? () => {} : onClose}
      title={t('profile.title')}
      actions={(
        <>
          <DialogButton onClick={onClose} disabled={busy}>{t('common.cancel')}</DialogButton>
          <DialogButton primary onClick={save} disabled={busy}>{t('profile.save')}</DialogButton>
        </>
      )}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1.43em' }}>
        <section style={{ display: 'flex', alignItems: 'center', gap: '0.9em' }}>
          <div style={{ width: '4em', height: '4em', borderRadius: '50%', overflow: 'hidden', background: 'var(--surface-2)', flexShrink: 0 }}>
            {avatar && <img src={avatar} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4em', alignItems: 'flex-start' }}>
            <button type="button" onClick={() => fileRef.current && fileRef.current.click()} style={{ ...chip(false), padding: '0.4em 0.8em' }}>{t('profile.choosePhoto')}</button>
            {avatar && <button type="button" onClick={removeImage} style={{ border: 'none', background: 'transparent', color: 'var(--text-muted)', padding: 0, fontFamily: 'inherit', cursor: 'pointer' }}>{t('profile.removePhoto')}</button>}
            <input ref={fileRef} type="file" accept="image/*" onChange={pickImage} style={{ display: 'none' }} />
          </div>
        </section>

        {showCourse && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: '0.5em' }}>
            <div style={{ fontSize: '0.857em', color: 'var(--text-muted)' }}>{t('profile.course')}</div>
            <div>
              <FilterSelect
                fontPx={16}
                label={t('profile.course')}
                value={draftCourse}
                onChange={setDraftCourse}
                allLabel={t('profile.courseAll')}
                plain
                theme={courseTheme(undefined)}
                options={courseLettersFor(studentId).map((l) => ({ id: l, label: t('profile.courseSuffix', { l }) }))}
              />
            </div>
          </section>
        )}

        {Object.keys(electiveGroupsOf(gradeOf(studentId))).length > 0 && (
          <section>
            <div style={{ fontSize: '0.857em', color: 'var(--text-muted)', marginBottom: '0.5em' }}>{t('profile.subject')}</div>
            {Object.entries(electiveGroupsOf(gradeOf(studentId))).map(([group, g]) => (
              <div key={group} style={{ marginBottom: '0.8em' }}>
                <div style={{ fontSize: '0.786em', color: 'var(--text-muted)', marginBottom: '0.4em' }}>{group}・{t('profile.pickHint').replace('{n}', g.pick)}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6em' }}>
                  {g.subjects.map((name) => (
                    <label key={name} style={{ display: 'flex', alignItems: 'center', gap: '0.6em', color: 'var(--text-strong)', cursor: 'pointer', opacity: !draftSubjects.includes(name) && fullIn(g) ? 0.45 : 1 }}>
                      <Checkbox checked={draftSubjects.includes(name)} disabled={!draftSubjects.includes(name) && fullIn(g)} onCheckedChange={() => toggleSubject(name, g)} aria-label={name} />
                      {name}
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </section>
        )}

        {note && <div style={{ fontSize: '0.857em', color: 'var(--text-strong)' }}>{note}</div>}
      </div>
    </ModalDialog>
  );
}
