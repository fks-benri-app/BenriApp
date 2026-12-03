// アカウントの削除を、GAS の窓口で行う。消すのは、アプリのデータ・通知の登録・認証(学校のアカウントと Classroom は消さない)。
import { gasJsonp } from '../material/gasFetch';

export async function deleteMyAccount() {
  const res = await gasJsonp({ action: 'deleteAccount' });
  if (res?.error) throw new Error(res.error);
  return res;
}
