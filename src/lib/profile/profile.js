// 生徒の設定(講座・選択教科は Firestore に保存、アイコン画像は端末だけに保存)。
import { useEffect, useState } from 'react';
import settingsOptions from '../../data/settingsOptions.json';
import timetableLayout from '../../data/timetableLayout.json';
import { updateUserDoc, userDoc } from '../data/firestoreLazy';
import { peekLive, watchLive } from '../data/liveStore';
import { storage } from '../data/storage';

export const OPTIONS = settingsOptions;

// 学籍番号の先頭2桁から学年(1〜3)を出す。範囲外や形式が違うときは null(Settings の classOf と同じ基準)
export function gradeOf(id) {
  if (!/^\d{6}$/.test(id)) return null;
  const entry = 2000 + Number(id.slice(0, 2));
  const now = new Date();
  const year = now.getMonth() + 1 >= 4 ? now.getFullYear() : now.getFullYear() - 1;
  const grade = year - entry + 1;
  return grade >= 1 && grade <= 3 ? grade : null;
}

export const canChooseCourse = (id) => OPTIONS.courseGrades.includes(gradeOf(id));

// この生徒の学年で選べる講座の記号(学年ごとの一覧。学年が分からないときは空)
export function courseLettersFor(id) {
  const grade = gradeOf(id);
  return grade ? (timetableLayout.grades[String(grade)]?.letters || []) : []; // 講座の記号は時間割の並びから読む
}

// 学年の選択教科の群(例: { 社会: [...], 理科: [...] })。選択教科が無い学年は空
export const electiveGroupsOf = (grade) => (grade ? (OPTIONS.electiveSubjectsByGrade[String(grade)] || {}) : {});
export const electiveSubjectsOf = (grade) => Object.values(electiveGroupsOf(grade)).flat();

const EMPTY = { courseLetter: '', electiveSubjects: [] };
const profileKey = (id) => 'profile:' + id;

// users/{id} の設定(講座・選択教科)を購読する。端末に覚えておき、次回もすぐ出す
export function useProfile(studentId) {
  const [profile, setProfile] = useState(() => (studentId && peekLive(profileKey(studentId))) || EMPTY);
  useEffect(() => {
    setProfile((studentId && peekLive(profileKey(studentId))) || EMPTY); // 生徒が切り替わったら前の生徒の設定を残さない
  }, [studentId]);
  useEffect(() => {
    if (!studentId) return undefined;
    return watchLive(
      profileKey(studentId),
      userDoc(studentId),
      { onValue: setProfile },
      {
        derive: (snap) => {
          const d = (snap.exists() && snap.data()) || {};
          return {
            courseLetter: typeof d.courseLetter === 'string' ? d.courseLetter : '',
            electiveSubjects: Array.isArray(d.electiveSubjects) ? d.electiveSubjects.filter((x) => typeof x === 'string') : [],
          };
        },
        toStored: (v) => v,
      }
    );
  }, [studentId]);
  return profile;
}

// 講座と選択教科を保存する(本人だけが書けるよう、ルールで2つの項目に限っている)
export async function saveProfile(studentId, { courseLetter, electiveSubjects }) {
  const data = {};
  if (courseLetter !== undefined) data.courseLetter = courseLetter;
  if (electiveSubjects !== undefined) data.electiveSubjects = electiveSubjects;
  if (Object.keys(data).length) await updateUserDoc(studentId, data);
}

// アイコン画像(端末だけに保存。サーバーには送らない。端末を変えると消える)
const avatarKey = (id) => 'avatar:' + id;
export const loadAvatar = (id) => {
  try { return storage.get(avatarKey(id)) || ''; } catch { return ''; }
};
export const saveAvatar = (id, dataUrl) => {
  try { storage.set(avatarKey(id), dataUrl); } catch { /* 保存できなくても、この画面の表示は続ける */ }
};
export const clearAvatar = (id) => {
  try { storage.remove(avatarKey(id)); } catch { /* 無視 */ }
};

// 切り抜き(react-easy-crop の croppedAreaPixels)の範囲を、正方形の小さな JPEG にする(端末の保存を小さく保つため)
export function cropToAvatar(src, area, size = 160) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        canvas.getContext('2d').drawImage(img, area.x, area.y, area.width, area.height, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      } catch (e) {
        reject(e); // 例外で Promise が未解決のままにならないようにする
      }
    };
    img.onerror = () => reject(new Error('画像を読み込めませんでした'));
    img.src = src;
  });
}
