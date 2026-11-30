// 検索の結果 (見られるすべてのスペースから、名前で)
import { useEffect, useState } from 'react';
import { formatBytes } from '../../../api/src/logic';
import type { SearchHit } from '../../../api/src/types';
import { api } from '../api';
import type { Shared } from '../App';
import { IconSearch } from './Icons';
import { NodeIcon, shortDate, userLabel } from './ui';

export function SearchView(props: Shared & { q: string }) {
  const { q, users, me, handleError, go } = props;
  const [hits, setHits] = useState<SearchHit[] | null>(null);

  useEffect(() => {
    props.setActiveSpace('');
    api.search(q).then(setHits).catch(handleError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, handleError]);

  return (
    <>
      <div className="page-head">
        <h1 className="page-title">「{q}」の検索結果</h1>
      </div>
      {!hits ? (
        <div className="center-text muted">検索中…</div>
      ) : !hits.length ? (
        <div className="empty-state">
          <IconSearch size={36} />
          <p>見つかりませんでした。ことばを短くしてみてください</p>
        </div>
      ) : (
        <div className="card list-card">
          <ul className="trash-list">
            {hits.map((h) => (
              <li key={h.node.id}>
                <NodeIcon node={h.node} />
                <button
                  className="grow hit-main"
                  onClick={() => (h.node.type === 'folder' ? go({ kind: 'folder', id: h.node.id }) : props.preview(h.node))}
                >
                  <span className="ellipsis">{h.node.name}</span>
                  <span className="muted small ellipsis">
                    {[h.spaceName, h.folderPath].filter(Boolean).join(' / ')} · {shortDate(h.node.updatedAt)} · {userLabel(h.node.updatedBy, users, me.sub)}
                    {h.node.type === 'file' && ` · ${formatBytes(h.node.size)}`}
                  </span>
                </button>
                <button className="btn btn-small" onClick={() => go({ kind: 'folder', id: h.node.parentId })}>
                  場所を開く
                </button>
              </li>
            ))}
          </ul>
          {hits.length >= 100 && <div className="list-foot muted small">100 件まで表示しています</div>}
        </div>
      )}
    </>
  );
}
