// ファイルの詳細: 情報 / 版の履歴 / 共有リンク
import { useCallback, useEffect, useState } from 'react';
import { atLeast, formatBytes, LINK_DAYS } from '../../../api/src/logic';
import type { FileVersion, FsNode, ShareLink, SpaceView } from '../../../api/src/types';
import { api, download, shareUrl } from '../api';
import type { Shared } from '../App';
import { IconCopy, IconDownload, IconLink, IconTrash, IconUndo } from './Icons';
import { Confirm, fullDate, NodeIcon, Sheet, userLabel } from './ui';

export type DetailsTab = 'info' | 'versions' | 'links';

export function FileDetails(props: Shared & { node: FsNode; tab: DetailsTab; onClose: () => void }) {
  const { handleError, users, me } = props;
  const [tab, setTab] = useState<DetailsTab>(props.tab);
  const [info, setInfo] = useState<{ node: FsNode; space: SpaceView; path: FsNode[] } | null>(null);

  const load = useCallback(() => api.node(props.node.id).then(setInfo).catch(handleError), [props.node.id, handleError]);
  useEffect(() => {
    void load();
  }, [load]);

  const node = info?.node ?? props.node;
  const canEdit = info ? atLeast(info.space.myRole, 'editor') : false;
  const tabs: [DetailsTab, string][] = [
    ['info', '情報'],
    ['versions', '版の履歴'],
    ...(canEdit ? ([['links', '共有リンク']] as [DetailsTab, string][]) : []),
  ];

  return (
    <Sheet title="ファイルの詳細" onClose={props.onClose} wide>
      <div className="details-head">
        <NodeIcon node={node} size={30} />
        <div className="grow">
          <strong className="break">{node.name}</strong>
          <div className="muted small">{formatBytes(node.size)}</div>
        </div>
      </div>
      <div className="segmented small-seg" role="tablist">
        {tabs.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'info' && (
        <dl className="info-list">
          <dt>場所</dt>
          <dd>{info ? [info.space.name, ...info.path.slice(0, -1).map((p) => p.name)].join(' / ') : '…'}</dd>
          <dt>更新</dt>
          <dd>
            {fullDate(node.updatedAt)} ({userLabel(node.updatedBy, users, me.sub)})
          </dd>
          <dt>作成</dt>
          <dd>
            {fullDate(node.createdAt)} ({userLabel(node.createdBy, users, me.sub)})
          </dd>
          <dt>サイズ</dt>
          <dd>{formatBytes(node.size)} ({(node.size ?? 0).toLocaleString()} バイト)</dd>
        </dl>
      )}
      {tab === 'versions' && <Versions {...props} node={node} canEdit={canEdit} onChanged={load} />}
      {tab === 'links' && canEdit && <Links {...props} node={node} />}
      <div className="sheet-pad" />
    </Sheet>
  );
}

function Versions(props: Shared & { node: FsNode; canEdit: boolean; onChanged: () => void }) {
  const { node, handleError, users, me } = props;
  const [list, setList] = useState<FileVersion[] | null>(null);
  const [restoring, setRestoring] = useState<FileVersion | null>(null);
  const load = useCallback(() => api.versions(node.id).then(setList).catch(handleError), [node.id, handleError]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!list) return <p className="muted">読み込み中…</p>;
  return (
    <>
      <p className="muted small">上書きすると前の版が残ります。前の版は 90 日で自動的に消えます。</p>
      <ul className="version-list">
        {list.map((v, i) => (
          <li key={v.versionId}>
            <div className="grow">
              <div>
                <strong>版 {list.length - i}</strong>
                {v.current && <span className="chip chip-accent">いまの版</span>}
              </div>
              <div className="muted small">
                {fullDate(v.at)} · {v.by ? userLabel(v.by, users, me.sub) : '—'} · {formatBytes(v.size)}
              </div>
            </div>
            <button className="btn-icon" aria-label="この版をダウンロード" title="ダウンロード" onClick={() => download(node.id, v.versionId).catch(handleError)}>
              <IconDownload size={18} />
            </button>
            {!v.current && props.canEdit && (
              <button className="btn btn-small" onClick={() => setRestoring(v)}>
                <IconUndo size={16} /> 戻す
              </button>
            )}
          </li>
        ))}
      </ul>
      {restoring && (
        <Confirm
          title="この版に戻す"
          ok="戻す"
          message={<p>{fullDate(restoring.at)} の版を、いまの版にします。いまの版も履歴に残ります。</p>}
          onClose={() => setRestoring(null)}
          onOk={async () => {
            try {
              await api.restoreVersion(node.id, restoring.versionId);
              setRestoring(null);
              props.toast('前の版に戻しました');
              props.refresh();
              props.onChanged();
              await load();
            } catch (e) {
              handleError(e);
            }
          }}
        />
      )}
    </>
  );
}

function Links(props: Shared & { node: FsNode }) {
  const { node, handleError, toast, users, me } = props;
  const [list, setList] = useState<ShareLink[] | null>(null);
  const [days, setDays] = useState<number>(7);
  const [created, setCreated] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.links(node.id).then(setList).catch(handleError), [node.id, handleError]);
  useEffect(() => {
    void load();
  }, [load]);

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast('リンクをコピーしました');
    } catch {
      toast('コピーできませんでした。手で選んでコピーしてください', true);
    }
  };

  return (
    <>
      <div className="notice-box small">
        共有リンクを知っている人は、<strong>ログインしなくても</strong>このファイルをダウンロードできます。期限が来るか、止めると使えなくなります。
      </div>
      <div className="link-create">
        <label className="field">
          有効期限
          <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {LINK_DAYS.map((d) => (
              <option key={d} value={d}>
                {d} 日
              </option>
            ))}
          </select>
        </label>
        <button
          className="btn btn-primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const l = await api.createLink(node.id, days);
              const url = shareUrl(l.token);
              setCreated(url);
              await load();
              await copy(url);
            } catch (e) {
              handleError(e);
            } finally {
              setBusy(false);
            }
          }}
        >
          <IconLink /> リンクを作る
        </button>
      </div>
      {created && (
        <div className="created-link">
          <input className="input" readOnly value={created} onFocus={(e) => e.target.select()} />
          <button className="btn" onClick={() => copy(created)}>
            <IconCopy /> コピー
          </button>
          <p className="muted small">このリンクは今だけ表示されます (あとから見ることはできません)。</p>
        </div>
      )}
      <h3 className="sub-title">使えるリンク</h3>
      {!list ? (
        <p className="muted">読み込み中…</p>
      ) : !list.length ? (
        <p className="muted small">ありません</p>
      ) : (
        <ul className="version-list">
          {list.map((l) => (
            <li key={l.id}>
              <div className="grow">
                <div>{fullDate(l.expiresAt)} まで</div>
                <div className="muted small">
                  {userLabel(l.createdBy, users, me.sub)} が {fullDate(l.createdAt)} に作成 · {l.downloads} 回開かれた
                </div>
              </div>
              <button
                className="btn btn-small btn-danger"
                onClick={async () => {
                  try {
                    await api.deleteLink(node.id, l.id);
                    toast('リンクを止めました');
                    await load();
                  } catch (e) {
                    handleError(e);
                  }
                }}
              >
                <IconTrash size={16} /> 止める
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
