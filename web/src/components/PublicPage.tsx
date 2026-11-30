// 共有リンク (/s/<トークン>) を開いた人の画面。ログインはいらない
import { useEffect, useState } from 'react';
import { formatBytes, previewKind } from '../../../api/src/logic';
import type { PublicFile } from '../../../api/src/types';
import { api } from '../api';
import { IconDownload } from './Icons';
import { fullDate, NodeIcon } from './ui';

export function PublicPage({ token }: { token: string }) {
  const [file, setFile] = useState<PublicFile | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .publicFile(token)
      .then(setFile)
      .catch((e: Error) => setError(e.message));
  }, [token]);

  if (error) {
    return (
      <div className="center">
        <img src="/icon.svg" alt="" width={56} height={56} />
        <p className="error-text">{error}</p>
        <p className="muted small">共有した人に、新しいリンクをもらってください。</p>
      </div>
    );
  }
  if (!file) return <div className="center muted">読み込み中…</div>;

  const kind = previewKind(file.name);
  return (
    <div className="public">
      <header className="public-head">
        <img src="/icon.svg" alt="" width={28} height={28} />
        <strong>W-share</strong>
        <span className="muted small">共有されたファイル</span>
      </header>
      <div className="card public-card">
        <div className="details-head">
          <NodeIcon node={{ type: 'file', name: file.name }} size={32} />
          <div className="grow">
            <strong className="break">{file.name}</strong>
            <div className="muted small">
              {formatBytes(file.size)} · {fullDate(file.expiresAt)} までダウンロードできます
            </div>
          </div>
        </div>
        {file.previewUrl && kind === 'image' && <img className="public-preview" src={file.previewUrl} alt={file.name} />}
        {file.previewUrl && kind === 'video' && <video className="public-preview" src={file.previewUrl} controls playsInline />}
        {file.previewUrl && kind === 'audio' && <audio src={file.previewUrl} controls />}
        {file.previewUrl && kind === 'pdf' && <iframe className="public-frame" src={file.previewUrl} title={file.name} />}
        <a className="btn btn-primary btn-large" href={file.downloadUrl} rel="noopener noreferrer">
          <IconDownload /> ダウンロード
        </a>
        <p className="muted small">このページの URL を知っている人は誰でもダウンロードできます。ほかの人には渡さないでください。</p>
      </div>
    </div>
  );
}
