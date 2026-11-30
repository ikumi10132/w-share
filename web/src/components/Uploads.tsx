// 右下のアップロードの進み具合
import { useState } from 'react';
import { formatBytes } from '../../../api/src/logic';
import { IconClose, IconUpload } from './Icons';

export interface UploadItem {
  id: string;
  name: string;
  size: number;
  progress: number;
  status: 'waiting' | 'uploading' | 'done' | 'error' | 'canceled';
  error?: string;
  /** 新しい版として上書き */
  replace: boolean;
}

const LABEL: Record<UploadItem['status'], string> = {
  waiting: '待っています',
  uploading: '',
  done: '完了',
  error: 'エラー',
  canceled: '取り消しました',
};

export function Uploads({ items, onCancel, onClear }: { items: UploadItem[]; onCancel: (id: string) => void; onClear: () => void }) {
  const [open, setOpen] = useState(true);
  if (!items.length) return null;
  const active = items.filter((u) => u.status === 'uploading' || u.status === 'waiting');
  const errors = items.filter((u) => u.status === 'error').length;
  const total = items.reduce((s, u) => s + u.size, 0);
  const sent = items.reduce((s, u) => s + u.size * (u.status === 'done' ? 1 : u.progress), 0);

  return (
    <section className="uploads" aria-label="アップロード">
      <div className="uploads-head">
        <IconUpload size={18} />
        <button className="grow uploads-title" onClick={() => setOpen(!open)} aria-expanded={open}>
          {active.length ? `アップロード中 ${active.length} 件 (${Math.round((sent / Math.max(total, 1)) * 100)}%)` : `アップロード完了${errors ? ` (エラー ${errors} 件)` : ''}`}
        </button>
        {!active.length && (
          <button className="btn-icon btn-icon-s" aria-label="閉じる" onClick={onClear}>
            <IconClose size={18} />
          </button>
        )}
      </div>
      {open && (
        <ul className="uploads-list">
          {items.map((u) => (
            <li key={u.id} className={`up-${u.status}`}>
              <div className="up-line">
                <span className="grow ellipsis" title={u.name}>
                  {u.name}
                </span>
                <span className="muted small nowrap">
                  {u.status === 'uploading' ? `${Math.round(u.progress * 100)}%` : LABEL[u.status]}
                </span>
                {(u.status === 'uploading' || u.status === 'waiting') && (
                  <button className="btn-icon btn-icon-s" aria-label={`${u.name} を取り消す`} onClick={() => onCancel(u.id)}>
                    <IconClose size={16} />
                  </button>
                )}
              </div>
              {u.status === 'uploading' && (
                <div className="bar-track thin">
                  <div className="bar-fill" style={{ width: `${u.progress * 100}%` }} />
                </div>
              )}
              {u.status === 'error' && <div className="error-text small">{u.error}</div>}
              {u.status !== 'error' && (
                <div className="muted small">
                  {formatBytes(u.size)}
                  {u.replace && ' · 新しい版として上書き'}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
