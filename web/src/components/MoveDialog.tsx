// 移動先を選ぶ。編集できるスペースのフォルダをたどって「ここに移動」
import { useEffect, useState } from 'react';
import { atLeast } from '../../../api/src/logic';
import type { FolderListing, FsNode } from '../../../api/src/types';
import { api } from '../api';
import type { Shared } from '../App';
import { IconChevron, IconFolder, IconUser, IconUsers } from './Icons';
import { Sheet } from './ui';

export function MoveDialog(props: Shared & { node: FsNode; onClose: () => void }) {
  const { node, spaces, handleError } = props;
  const targets = spaces.filter((s) => atLeast(s.myRole, 'editor'));
  const [at, setAt] = useState<string | null>(null);
  const [data, setData] = useState<FolderListing | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!at) return setData(null);
    let alive = true;
    api
      .folder(at)
      .then((d) => alive && setData(d))
      .catch(handleError);
    return () => {
      alive = false;
    };
  }, [at, handleError]);

  const here = data ? (data.folder?.id ?? data.space.id) : null;
  // 自分自身の中には移せない
  const blocked = !here || here === node.parentId || here === node.id || !!data?.path.some((p) => p.id === node.id);

  return (
    <Sheet
      title={`「${node.name}」を移動`}
      onClose={props.onClose}
      foot={
        <button
          className="btn btn-primary btn-block"
          disabled={blocked || busy}
          onClick={async () => {
            setBusy(true);
            try {
              await api.updateNode(node.id, { parentId: here! });
              props.toast(`「${data!.folder?.name ?? data!.space.name}」に移動しました`);
              props.refresh();
              props.onClose();
            } catch (e) {
              handleError(e);
            } finally {
              setBusy(false);
            }
          }}
        >
          {here === node.parentId ? 'いまの場所です' : 'ここに移動'}
        </button>
      }
    >
      {!at || !data ? (
        <ul className="pick-list">
          {targets.map((s) => (
            <li key={s.id}>
              <button onClick={() => setAt(s.id)}>
                {s.kind === 'personal' ? <IconUser /> : <IconUsers />}
                <span className="grow">{s.name}</span>
                <IconChevron />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <nav className="crumbs small-crumbs">
            <button onClick={() => setAt(null)}>移動先</button>
            <span className="crumb">
              <IconChevron />
              <button onClick={() => setAt(data.space.id)}>{data.space.name}</button>
            </span>
            {data.path.map((p) => (
              <span key={p.id} className="crumb">
                <IconChevron />
                <button onClick={() => setAt(p.id)}>{p.name}</button>
              </span>
            ))}
          </nav>
          <ul className="pick-list">
            {data.items
              .filter((n) => n.type === 'folder')
              .map((f) => (
                <li key={f.id}>
                  <button disabled={f.id === node.id} onClick={() => setAt(f.id)}>
                    <IconFolder />
                    <span className="grow">{f.name}</span>
                    <IconChevron />
                  </button>
                </li>
              ))}
            {!data.items.some((n) => n.type === 'folder') && <li className="muted small pad">フォルダはありません</li>}
          </ul>
          {node.spaceId !== data.space.id && (
            <p className="muted small">
              ほかのスペースに移すと、見られる人が「{data.space.name}」の共有相手に変わります。
            </p>
          )}
        </>
      )}
    </Sheet>
  );
}
