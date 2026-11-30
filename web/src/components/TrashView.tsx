// スペースのごみ箱。30 日で自動的に消える
import { useEffect, useState } from 'react';
import { formatBytes, TRASH_DAYS } from '../../../api/src/logic';
import type { FsNode } from '../../../api/src/types';
import { api } from '../api';
import type { Shared } from '../App';
import { IconChevron, IconTrash, IconUndo } from './Icons';
import { Confirm, NodeIcon, shortDate, userLabel } from './ui';

export function TrashView(props: Shared & { spaceId: string }) {
  const { spaceId, spaces, users, me, handleError, toast, go, version, refresh } = props;
  const space = spaces.find((s) => s.id === spaceId);
  const [items, setItems] = useState<FsNode[] | null>(null);
  const [confirm, setConfirm] = useState<{ node?: FsNode } | null>(null);

  useEffect(() => {
    props.setActiveSpace(spaceId);
    api.trash(spaceId).then(setItems).catch(handleError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spaceId, version, handleError]);

  const daysLeft = (n: FsNode) => Math.max(0, TRASH_DAYS - Math.floor((Date.now() - Date.parse(n.deletedAt!)) / 86400_000));

  return (
    <>
      <div className="page-head">
        <div className="grow">
          <nav className="crumbs">
            <button onClick={() => go({ kind: 'folder', id: spaceId })}>{space?.name ?? 'スペース'}</button>
            <span className="crumb">
              <IconChevron />
              <button className="current">ごみ箱</button>
            </span>
          </nav>
          <p className="muted small">ごみ箱に入れてから {TRASH_DAYS} 日たつと、自動的に完全に削除されます。</p>
        </div>
        {!!items?.length && (
          <button className="btn btn-danger" onClick={() => setConfirm({})}>
            <IconTrash /> ごみ箱を空にする
          </button>
        )}
      </div>
      {!items ? (
        <div className="center-text muted">読み込み中…</div>
      ) : !items.length ? (
        <div className="empty-state">
          <IconTrash size={36} />
          <p>ごみ箱は空です</p>
        </div>
      ) : (
        <div className="card list-card">
          <ul className="trash-list">
            {items.map((n) => (
              <li key={n.id}>
                <NodeIcon node={n} />
                <div className="grow">
                  <div className="ellipsis">{n.name}</div>
                  <div className="muted small">
                    {shortDate(n.deletedAt)} に {userLabel(n.deletedBy, users, me.sub)} が削除 · あと {daysLeft(n)} 日
                    {n.type === 'file' && ` · ${formatBytes(n.size)}`}
                  </div>
                </div>
                <button
                  className="btn btn-small"
                  onClick={async () => {
                    try {
                      await api.restore(n.id);
                      toast(`「${n.name}」を元に戻しました`);
                      refresh();
                    } catch (e) {
                      handleError(e);
                    }
                  }}
                >
                  <IconUndo size={16} /> 元に戻す
                </button>
                <button className="btn-icon" aria-label={`${n.name} を完全に削除`} title="完全に削除" onClick={() => setConfirm({ node: n })}>
                  <IconTrash size={18} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {confirm && (
        <Confirm
          title={confirm.node ? '完全に削除' : 'ごみ箱を空にする'}
          ok="完全に削除"
          danger
          message={<p>{confirm.node ? `「${confirm.node.name}」` : 'ごみ箱のすべて'}を完全に削除します。版の履歴・共有リンクも消え、元に戻せません。</p>}
          onClose={() => setConfirm(null)}
          onOk={async () => {
            try {
              if (confirm.node) await api.purge(confirm.node.id);
              else await api.emptyTrash(spaceId);
              setConfirm(null);
              toast('完全に削除しました');
              refresh();
            } catch (e) {
              handleError(e);
            }
          }}
        />
      )}
    </>
  );
}
