import { useEffect, useRef, useState } from 'react';
import { atLeast, formatBytes, nameKey, previewKind } from '../../../api/src/logic';
import type { FolderListing, FsNode } from '../../../api/src/types';
import { api, download } from '../api';
import type { Shared } from '../App';
import { IconChevron, IconDownload, IconFolderPlus, IconGear, IconHistory, IconLink, IconMore, IconMove, IconPencil, IconTrash, IconUpload, IconUsers } from './Icons';
import { Confirm, NameDialog, NodeIcon, Sheet, shortDate, userLabel } from './ui';

type Dialog =
  | { kind: 'newFolder' }
  | { kind: 'rename'; node: FsNode }
  | { kind: 'trash'; node: FsNode }
  | { kind: 'conflict'; files: File[]; clashes: Map<string, string> }
  | { kind: 'menu'; node: FsNode };

export function FolderView(props: Shared & { id: string }) {
  const { id, me, users, handleError, toast, refresh, version, go } = props;
  const [data, setData] = useState<FolderListing | null>(null);
  const [notFound, setNotFound] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);

  useEffect(() => {
    let alive = true;
    api
      .folder(id)
      .then((d) => {
        if (!alive) return;
        setData(d);
        props.setActiveSpace(d.space.id);
      })
      .catch((e: Error) => {
        if (!alive) return;
        if (/見つかりません/.test(e.message)) setNotFound(e.message);
        else handleError(e);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, version, handleError]);

  if (notFound) {
    return (
      <div className="empty-state">
        <p>{notFound}</p>
        <button className="btn" onClick={() => go({ kind: 'folder', id: props.spaces[0]!.id })}>マイファイルへ</button>
      </div>
    );
  }
  if (!data) return <div className="center-text muted">読み込み中…</div>;

  const { space, path, items } = data;
  const canEdit = atLeast(space.myRole, 'editor');
  const parentId = data.folder?.id ?? space.id;

  /** 同じ名前のファイルがあれば、上書き (新しい版) か両方残すかを聞く */
  const startUpload = (files: File[]) => {
    if (!files.length) return;
    if (!canEdit) return toast('このフォルダには追加できません (見るだけ)', true);
    const existing = new Map(items.filter((n) => n.type === 'file').map((n) => [nameKey(n.name), n.id]));
    const clashes = new Map<string, string>();
    for (const f of files) {
      const hit = existing.get(nameKey(f.name));
      if (hit) clashes.set(f.name, hit);
    }
    if (clashes.size) setDialog({ kind: 'conflict', files, clashes });
    else props.upload(files, { parentId });
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    // フォルダのドロップは受け付けない (中身がない File になる)
    const files = [...e.dataTransfer.files].filter((f) => f.size > 0 || f.type);
    if (files.length < e.dataTransfer.files.length) toast('フォルダはアップロードできません。中のファイルを選んでください', true);
    startUpload(files);
  };

  const openNode = (n: FsNode) => (n.type === 'folder' ? go({ kind: 'folder', id: n.id }) : props.preview(n, items));

  const menuActions = (n: FsNode) => {
    const close = () => setDialog(null);
    const act = (fn: () => void) => () => {
      close();
      fn();
    };
    return (
      <div className="menu-list">
        {n.type === 'file' && (
          <button onClick={act(() => download(n.id).catch(handleError))}>
            <IconDownload /> ダウンロード
          </button>
        )}
        {n.type === 'file' && canEdit && (
          <button onClick={act(() => props.details(n, 'links'))}>
            <IconLink /> 共有リンク
          </button>
        )}
        {n.type === 'file' && (
          <button onClick={act(() => props.details(n, 'versions'))}>
            <IconHistory /> 版の履歴
          </button>
        )}
        {canEdit && (
          <>
            <button onClick={() => setDialog({ kind: 'rename', node: n })}>
              <IconPencil /> 名前を変更
            </button>
            <button onClick={act(() => props.move(n))}>
              <IconMove /> 移動
            </button>
            <button className="danger" onClick={() => setDialog({ kind: 'trash', node: n })}>
              <IconTrash /> ごみ箱へ
            </button>
          </>
        )}
      </div>
    );
  };

  const memberCount = Object.keys(space.members).length;

  return (
    <div
      className={`folder-view${dragging ? ' dragging' : ''}`}
      onDragEnter={(e) => {
        if (!canEdit || !e.dataTransfer.types.includes('Files')) return;
        dragDepth.current++;
        setDragging(true);
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragging(false);
      }}
      onDragOver={(e) => canEdit && e.preventDefault()}
      onDrop={onDrop}
    >
      <div className="page-head">
        <div className="grow">
          <nav className="crumbs" aria-label="場所">
            <button className={path.length ? '' : 'current'} onClick={() => go({ kind: 'folder', id: space.id })}>
              {space.name}
            </button>
            {path.map((p, i) => (
              <span key={p.id} className="crumb">
                <IconChevron />
                <button className={i === path.length - 1 ? 'current' : ''} onClick={() => go({ kind: 'folder', id: p.id })}>
                  {p.name}
                </button>
              </span>
            ))}
          </nav>
          {!path.length && (
            <div className="space-meta">
              {space.kind === 'shared' ? (
                <button className="link-chip" onClick={() => props.editSpace(space)}>
                  <IconUsers size={16} /> {memberCount} 人で共有
                </button>
              ) : (
                <span className="muted small">自分だけが見られます</span>
              )}
              {space.kind === 'shared' && <span className="role-chip">{space.myRole === 'owner' ? 'オーナー' : space.myRole === 'editor' ? '編集できる' : '見るだけ'}</span>}
              {space.description && <span className="muted small">{space.description}</span>}
            </div>
          )}
        </div>
        <div className="toolbar">
          {canEdit && (
            <>
              <button className="btn btn-primary" onClick={() => fileInput.current?.click()}>
                <IconUpload /> アップロード
              </button>
              <button className="btn" onClick={() => setDialog({ kind: 'newFolder' })}>
                <IconFolderPlus /> <span className="hide-s">新しいフォルダ</span>
              </button>
            </>
          )}
          {space.kind === 'shared' && (
            <button className="btn btn-icon-outline" aria-label="共有フォルダの設定" title="共有フォルダの設定" onClick={() => props.editSpace(space)}>
              <IconGear />
            </button>
          )}
          {canEdit && (
            <button className="btn btn-icon-outline" aria-label="ごみ箱" title="ごみ箱" onClick={() => go({ kind: 'trash', spaceId: space.id })}>
              <IconTrash />
            </button>
          )}
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              startUpload([...(e.target.files ?? [])]);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {items.length === 0 ? (
        <div className="empty-state drop-hint">
          <IconUpload size={36} />
          <p>{canEdit ? 'ここにファイルをドラッグするか、「アップロード」から追加してください' : 'まだ何もありません'}</p>
        </div>
      ) : (
        <div className="card list-card">
          <table className="file-table">
            <thead>
              <tr>
                <th>名前</th>
                <th className="col-date">更新</th>
                <th className="col-by">更新した人</th>
                <th className="col-size num-col">サイズ</th>
                <th className="col-act" aria-label="操作" />
              </tr>
            </thead>
            <tbody>
              {items.map((n) => (
                <tr key={n.id} onClick={() => openNode(n)} onContextMenu={(e) => {
                  e.preventDefault();
                  setDialog({ kind: 'menu', node: n });
                }}>
                  <td>
                    <div className="name-cell">
                      <NodeIcon node={n} />
                      <span className="name-text">
                        <button className="row-link" onClick={(e) => {
                          e.stopPropagation();
                          openNode(n);
                        }}>
                          {n.name}
                        </button>
                        <span className="row-sub">
                          {shortDate(n.updatedAt)} · {userLabel(n.updatedBy, users, me.sub)}
                          {n.type === 'file' && ` · ${formatBytes(n.size)}`}
                        </span>
                      </span>
                    </div>
                  </td>
                  <td className="col-date muted" title={n.updatedAt}>{shortDate(n.updatedAt)}</td>
                  <td className="col-by muted">{userLabel(n.updatedBy, users, me.sub)}</td>
                  <td className="col-size num-col muted">{n.type === 'file' ? formatBytes(n.size) : ''}</td>
                  <td className="col-act">
                    <div className="row-actions">
                      {n.type === 'file' && (
                        <button className="btn-icon hover-only" aria-label="ダウンロード" title="ダウンロード" onClick={(e) => {
                          e.stopPropagation();
                          download(n.id).catch(handleError);
                        }}>
                          <IconDownload size={18} />
                        </button>
                      )}
                      <button className="btn-icon" aria-label={`${n.name} の操作`} onClick={(e) => {
                        e.stopPropagation();
                        setDialog({ kind: 'menu', node: n });
                      }}>
                        <IconMore />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="list-foot muted small">
            フォルダ {items.filter((n) => n.type === 'folder').length} 個 · ファイル {items.filter((n) => n.type === 'file').length} 個 ·{' '}
            {formatBytes(items.reduce((s, n) => s + (n.size ?? 0), 0))}
          </div>
        </div>
      )}

      {dragging && (
        <div className="drop-overlay" aria-hidden="true">
          <IconUpload size={40} />
          <strong>「{data.folder?.name ?? space.name}」にアップロード</strong>
        </div>
      )}

      {dialog?.kind === 'menu' && (
        <Sheet title={dialog.node.name} onClose={() => setDialog(null)}>
          <div className="menu-head">
            <NodeIcon node={dialog.node} size={28} />
            <div className="muted small">
              {dialog.node.type === 'file' ? `${formatBytes(dialog.node.size)} · ` : ''}
              {shortDate(dialog.node.updatedAt)} に {userLabel(dialog.node.updatedBy, users, me.sub)} が更新
              {dialog.node.type === 'file' && !previewKind(dialog.node.name) && ' · ブラウザでは表示できない種類'}
            </div>
          </div>
          {menuActions(dialog.node)}
          <div className="sheet-pad" />
        </Sheet>
      )}
      {dialog?.kind === 'newFolder' && (
        <NameDialog
          title="新しいフォルダ"
          label="フォルダの名前"
          submit="作成"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            try {
              await api.createFolder(parentId, name);
              setDialog(null);
              refresh();
            } catch (e) {
              handleError(e);
            }
          }}
        />
      )}
      {dialog?.kind === 'rename' && (
        <NameDialog
          title="名前を変更"
          label="新しい名前"
          submit="変更"
          initial={dialog.node.name}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            try {
              await api.updateNode(dialog.node.id, { name });
              setDialog(null);
              refresh();
            } catch (e) {
              handleError(e);
            }
          }}
        />
      )}
      {dialog?.kind === 'trash' && (
        <Confirm
          title="ごみ箱へ"
          ok="ごみ箱へ"
          danger
          message={
            <p>
              「{dialog.node.name}」{dialog.node.type === 'folder' ? 'と中身すべて' : ''}をごみ箱に入れます。
              <br />
              30 日以内ならごみ箱から元に戻せます。共有リンクはその間使えなくなります。
            </p>
          }
          onClose={() => setDialog(null)}
          onOk={async () => {
            try {
              await api.trashNode(dialog.node.id);
              setDialog(null);
              toast(`「${dialog.node.name}」をごみ箱に入れました`);
              refresh();
            } catch (e) {
              handleError(e);
            }
          }}
        />
      )}
      {dialog?.kind === 'conflict' && (
        <Sheet
          title="同じ名前のファイルがあります"
          onClose={() => setDialog(null)}
          foot={
            <div className="btn-col">
              <button
                className="btn btn-primary btn-block"
                onClick={() => {
                  props.upload(dialog.files, { parentId }, dialog.clashes);
                  setDialog(null);
                }}
              >
                新しい版として上書き
              </button>
              <button
                className="btn btn-block"
                onClick={() => {
                  props.upload(dialog.files, { parentId });
                  setDialog(null);
                }}
              >
                名前を変えて両方残す
              </button>
            </div>
          }
        >
          <p>このフォルダには、次の名前のファイルがもうあります。</p>
          <ul className="plain-list">
            {[...dialog.clashes.keys()].map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <p className="muted small">上書きしても前の版は「版の履歴」に 90 日残り、いつでも戻せます。</p>
        </Sheet>
      )}
    </div>
  );
}
