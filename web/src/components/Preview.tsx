// ファイルのプレビュー。画面いっぱいに表示し、左右の矢印 (←→ キー) で同じフォルダの前後のファイルに移る
import { useEffect, useState } from 'react';
import { formatBytes, previewKind } from '../../../api/src/logic';
import type { FsNode } from '../../../api/src/types';
import { api, download } from '../api';
import { IconChevron, IconClose, IconDownload, IconInfo } from './Icons';
import { NodeIcon } from './ui';

const TEXT_LIMIT = 512 * 1024;

export function Preview(props: {
  node: FsNode;
  list: FsNode[];
  onChange: (n: FsNode) => void;
  onClose: () => void;
  onDetails: (n: FsNode) => void;
  handleError: (e: unknown) => void;
}) {
  const { node, list, onChange, onClose } = props;
  const kind = previewKind(node.name);
  const [url, setUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const idx = list.findIndex((n) => n.id === node.id);
  const prev = idx > 0 ? list[idx - 1] : undefined;
  const next = idx >= 0 && idx < list.length - 1 ? list[idx + 1] : undefined;

  useEffect(() => {
    let alive = true;
    setUrl(null);
    setText(null);
    setFailed(null);
    if (!kind) return;
    (async () => {
      try {
        const { url } = await api.fileUrl(node.id, 'inline');
        if (!alive) return;
        if (kind === 'text') {
          // 大きいものは先頭だけ読む
          const res = await fetch(url, { headers: { Range: `bytes=0-${TEXT_LIMIT - 1}` } });
          if (!res.ok && res.status !== 206) throw new Error('読み込めませんでした');
          const body = await res.text();
          if (alive) setText((node.size ?? 0) > TEXT_LIMIT ? `${body}\n\n…(長いので先頭だけ表示しています。全体はダウンロードしてください)` : body);
        } else setUrl(url);
      } catch (e) {
        if (alive) setFailed(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [node.id, node.size, kind]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && prev) onChange(prev);
      if (e.key === 'ArrowRight' && next) onChange(next);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [prev, next, onChange, onClose]);

  let body;
  if (!kind) {
    body = (
      <div className="preview-none">
        <NodeIcon node={node} size={56} />
        <p>このファイルはブラウザでは表示できません</p>
        <button className="btn btn-primary" onClick={() => download(node.id).catch(props.handleError)}>
          <IconDownload /> ダウンロード ({formatBytes(node.size)})
        </button>
      </div>
    );
  } else if (failed) body = <p className="preview-none">{failed}</p>;
  else if (kind === 'text') body = text === null ? <p className="preview-none">読み込み中…</p> : <pre className="preview-text">{text}</pre>;
  else if (!url) body = <p className="preview-none">読み込み中…</p>;
  else if (kind === 'image') body = <img className="preview-media" src={url} alt={node.name} />;
  else if (kind === 'video') body = <video className="preview-media" src={url} controls playsInline autoPlay />;
  else if (kind === 'audio') body = <audio src={url} controls autoPlay />;
  else body = <iframe className="preview-frame" src={url} title={node.name} />;

  return (
    <div className="preview" role="dialog" aria-modal="true" aria-label={node.name}>
      <div className="preview-bar">
        <button className="btn-icon" aria-label="閉じる" onClick={onClose}>
          <IconClose />
        </button>
        <div className="preview-title">
          <strong>{node.name}</strong>
          <span>{formatBytes(node.size)}{list.length > 1 && idx >= 0 ? ` · ${idx + 1} / ${list.length}` : ''}</span>
        </div>
        <button className="btn-icon" aria-label="詳細" title="詳細 (版の履歴・共有リンク)" onClick={() => props.onDetails(node)}>
          <IconInfo />
        </button>
        <button className="btn-icon" aria-label="ダウンロード" title="ダウンロード" onClick={() => download(node.id).catch(props.handleError)}>
          <IconDownload />
        </button>
      </div>
      <div className="preview-body" onClick={(e) => e.target === e.currentTarget && onClose()}>
        {body}
        {prev && (
          <button className="preview-nav left" aria-label="前のファイル" onClick={() => onChange(prev)}>
            <span className="flip"><IconChevron size={24} /></span>
          </button>
        )}
        {next && (
          <button className="preview-nav right" aria-label="次のファイル" onClick={() => onChange(next)}>
            <IconChevron size={24} />
          </button>
        )}
      </div>
    </div>
  );
}
