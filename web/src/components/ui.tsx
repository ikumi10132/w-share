// 画面のあちこちで使う小さな部品
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { FsNode, UserInfo } from '../../../api/src/types';
import { extOf, previewKind } from '../../../api/src/logic';
import { IconArchive, IconClose, IconDoc, IconFile, IconFolder, IconImage, IconMusic, IconSheet, IconVideo } from './Icons';

/** スマホは下から、PC は中央に出るダイアログ */
export function Sheet(props: { title: string; onClose: () => void; children: ReactNode; foot?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [props]);
  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={`sheet${props.wide ? ' sheet-wide' : ''}`} role="dialog" aria-modal="true" aria-label={props.title}>
        <div className="sheet-head">
          <span />
          <h2>{props.title}</h2>
          <button className="btn-icon close-btn" aria-label="閉じる" onClick={props.onClose}>
            <IconClose />
          </button>
        </div>
        {props.children}
        {props.foot && <div className="sheet-foot">{props.foot}</div>}
      </div>
    </div>
  );
}

/** 名前を入れるダイアログ (新しいフォルダ・名前の変更) */
export function NameDialog(props: {
  title: string;
  initial?: string;
  label: string;
  submit: string;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(props.initial ?? '');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    // 名前の変更では拡張子の前までを選ぶ
    const dot = (props.initial ?? '').lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 ? dot : el.value.length);
  }, [props.initial]);
  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await props.onSubmit(name.trim());
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      title={props.title}
      onClose={props.onClose}
      foot={
        <button className="btn btn-primary btn-block" disabled={!name.trim() || busy} onClick={submit}>
          {props.submit}
        </button>
      }
    >
      <label className="field">
        {props.label}
        <input ref={ref} className="input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
      </label>
    </Sheet>
  );
}

/** 確認のダイアログ */
export function Confirm(props: { title: string; message: ReactNode; ok: string; danger?: boolean; onClose: () => void; onOk: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Sheet
      title={props.title}
      onClose={props.onClose}
      foot={
        <div className="btn-row end">
          <button className="btn" onClick={props.onClose}>やめる</button>
          <button
            className={`btn ${props.danger ? 'btn-danger-solid' : 'btn-primary'}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await props.onOk();
              } finally {
                setBusy(false);
              }
            }}
          >
            {props.ok}
          </button>
        </div>
      }
    >
      <div className="confirm-body">{props.message}</div>
    </Sheet>
  );
}

/** ファイルの種類に合わせたアイコン */
export function NodeIcon({ node, size = 22 }: { node: Pick<FsNode, 'type' | 'name'>; size?: number }) {
  if (node.type === 'folder') return <span className="node-icon ni-folder"><IconFolder size={size} /></span>;
  const k = previewKind(node.name);
  const e = extOf(node.name);
  if (k === 'image') return <span className="node-icon ni-image"><IconImage size={size} /></span>;
  if (k === 'video') return <span className="node-icon ni-video"><IconVideo size={size} /></span>;
  if (k === 'audio') return <span className="node-icon ni-audio"><IconMusic size={size} /></span>;
  if (k === 'pdf') return <span className="node-icon ni-pdf"><IconDoc size={size} /></span>;
  if (['xls', 'xlsx', 'csv', 'numbers', 'tsv'].includes(e)) return <span className="node-icon ni-sheet"><IconSheet size={size} /></span>;
  if (['doc', 'docx', 'pages', 'txt', 'md', 'rtf', 'ppt', 'pptx', 'key'].includes(e)) return <span className="node-icon ni-doc"><IconDoc size={size} /></span>;
  if (['zip', 'gz', 'tar', '7z', 'rar'].includes(e)) return <span className="node-icon ni-archive"><IconArchive size={size} /></span>;
  return <span className="node-icon ni-file"><IconFile size={size} /></span>;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 今日なら時刻、今年なら月日、それより前は年月日 */
export function shortDate(iso: string | undefined, now = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (d.toDateString() === now.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

export function fullDate(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** sub から表示名を出す。未設定ならメールアドレスの @ の前 (自分は「自分」) */
export function userLabel(sub: string | undefined, users: UserInfo[], me: string): string {
  if (!sub) return '';
  if (sub === me) return '自分';
  const user = users.find((u) => u.sub === sub);
  return user ? user.name || user.email.split('@')[0]! : '(いない人)';
}
