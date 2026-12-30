// 共有フォルダの作成・設定 (名前・説明・共有の相手と役割・容量・削除)
import { useEffect, useState } from 'react';
import { formatBytes } from '../../../api/src/logic';
import { ROLE_LABELS, ROLES, type Role, type SpaceView, type Usage } from '../../../api/src/types';
import { api } from '../api';
import type { Shared } from '../App';
import { IconTrash } from './Icons';
import { Confirm, Sheet } from './ui';

export function SpaceSettings(props: Shared & { space: SpaceView | null; onClose: () => void }) {
  const { space, users, me, handleError, toast } = props;
  const creating = !space;
  const isOwner = creating || space.myRole === 'owner';
  const [name, setName] = useState(space?.name ?? '');
  const [description, setDescription] = useState(space?.description ?? '');
  const [members, setMembers] = useState<Record<string, Role>>(space?.members ?? { [me.sub]: 'owner' });
  const [adding, setAdding] = useState('');
  const [usage, setUsage] = useState<Usage | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (space) api.usage(space.id).then(setUsage).catch(handleError);
  }, [space, handleError]);

  // 表示名は本人が自由に決められるので、共有の相手を選ぶ場面ではメールアドレスも出す
  const who = (u: { email: string; name?: string }) => (u.name ? `${u.name} (${u.email})` : u.email);
  const labelOf = (sub: string) => {
    const user = users.find((u) => u.sub === sub);
    return user ? who(user) : '(W-share を使えなくなった人)';
  };
  const candidates = users.filter((u) => !members[u.sub]);
  const owners = Object.values(members).filter((r) => r === 'owner').length;

  const save = async () => {
    setBusy(true);
    try {
      if (creating) {
        const s = await api.createSpace({ name, description, members });
        await props.reloadSpaces();
        toast(`「${s.name}」を作りました`);
        props.go({ kind: 'folder', id: s.id });
      } else {
        const r = await api.updateSpace(space.id, { name, description, members });
        await props.reloadSpaces();
        toast('保存しました');
        if ('removed' in r) props.go({ kind: 'folder', id: props.spaces[0]!.id });
        else props.refresh();
      }
      props.onClose();
    } catch (e) {
      handleError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title={creating ? '共有フォルダを作る' : isOwner ? '共有フォルダの設定' : '共有フォルダの情報'}
      onClose={props.onClose}
      foot={
        isOwner ? (
          <button className="btn btn-primary btn-block" disabled={!name.trim() || busy || owners === 0} onClick={save}>
            {creating ? '作成' : '保存'}
          </button>
        ) : undefined
      }
    >
      <label className="field">
        名前
        <input className="input" value={name} maxLength={120} disabled={!isOwner} onChange={(e) => setName(e.target.value)} placeholder="例: 家族の写真、仕事の資料" />
      </label>
      <label className="field">
        説明 (任意)
        <input className="input" value={description} maxLength={500} disabled={!isOwner} onChange={(e) => setDescription(e.target.value)} />
      </label>

      <fieldset className="picker">
        <legend>共有の相手</legend>
        <ul className="member-list">
          {Object.entries(members)
            .sort(([a], [b]) => (a === me.sub ? -1 : b === me.sub ? 1 : labelOf(a).localeCompare(labelOf(b))))
            .map(([sub, role]) => (
              <li key={sub}>
                <span className="grow ellipsis">
                  {labelOf(sub)}
                  {sub === me.sub && <span className="chip">自分</span>}
                </span>
                {isOwner ? (
                  <>
                    <select
                      className="input input-s"
                      aria-label={`${labelOf(sub)} の役割`}
                      value={role}
                      onChange={(e) => setMembers({ ...members, [sub]: e.target.value as Role })}
                    >
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABELS[r]}
                        </option>
                      ))}
                    </select>
                    <button
                      className="btn-icon"
                      aria-label={`${labelOf(sub)} を外す`}
                      onClick={() => {
                        const { [sub]: _, ...rest } = members;
                        setMembers(rest);
                      }}
                    >
                      <IconTrash size={18} />
                    </button>
                  </>
                ) : (
                  <span className="role-chip">{ROLE_LABELS[role]}</span>
                )}
              </li>
            ))}
        </ul>
        {isOwner && candidates.length > 0 && (
          <div className="add-member">
            <select className="input" value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="追加する人">
              <option value="">追加する人を選ぶ…</option>
              {candidates.map((u) => (
                <option key={u.sub} value={u.sub}>
                  {who(u)}
                </option>
              ))}
            </select>
            <button
              className="btn"
              disabled={!adding}
              onClick={() => {
                setMembers({ ...members, [adding]: 'editor' });
                setAdding('');
              }}
            >
              追加
            </button>
          </div>
        )}
        {owners === 0 && <p className="error-text small">オーナーを 1 人以上にしてください</p>}
        <p className="muted small">
          オーナー: 共有の相手を変えられる / 編集できる: ファイルの追加・変更・削除 / 見るだけ: 表示とダウンロード。
          {isOwner && ' 選べるのは W-share を使える人だけです (ダッシュボードのユーザー管理で追加)。'}
          {me.isAdmin && ' 管理者は、共有の相手でなくてもすべての共有フォルダを管理できます。'}
        </p>
      </fieldset>

      {usage && (
        <div className="usage">
          <div className="bar-head small">
            <span>使っている容量 (ごみ箱を含む)</span>
            <span className="num">
              {formatBytes(usage.bytes)} / {formatBytes(usage.quotaBytes)}
            </span>
          </div>
          <div className="bar-track">
            <div className="bar-fill" style={{ width: `${Math.min(100, (usage.bytes / usage.quotaBytes) * 100)}%` }} />
          </div>
          <div className="muted small">ファイル {usage.files} 個</div>
        </div>
      )}

      {!creating && isOwner && (
        <div className="danger-zone">
          <button className="btn btn-danger" onClick={() => setDeleting(true)}>
            <IconTrash /> この共有フォルダを削除
          </button>
          <p className="muted small">中のファイル・フォルダをすべて消し、ごみ箱も空にしてから削除できます。</p>
        </div>
      )}
      <div className="sheet-pad" />

      {deleting && space && (
        <Confirm
          title="共有フォルダを削除"
          ok="削除"
          danger
          message={<p>「{space.name}」を削除します。元に戻せません。</p>}
          onClose={() => setDeleting(false)}
          onOk={async () => {
            try {
              await api.deleteSpace(space.id);
              await props.reloadSpaces();
              toast('削除しました');
              props.onClose();
              props.go({ kind: 'folder', id: props.spaces[0]!.id });
            } catch (e) {
              setDeleting(false);
              handleError(e);
            }
          }}
        />
      )}
    </Sheet>
  );
}
