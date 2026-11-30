// AWS を使わない判定 (権限・名前・プレビューの種類)。画面からも読み込む
import type { FsNode, PreviewKind, Role, Space } from './types.js';

export const APP_GROUP = 'app-w-share';
export const ADMIN_GROUP = 'admin';
export const MAX_NAME = 120;
/** ごみ箱に入れてから完全に消すまでの日数 */
export const TRASH_DAYS = 30;
/** 共有リンクの有効日数の選択肢 */
export const LINK_DAYS = [1, 7, 30] as const;

const RANK: Record<Role, number> = { viewer: 1, editor: 2, owner: 3 };
export const atLeast = (role: Role | null, need: Role) => !!role && RANK[role] >= RANK[need];

export const personalSpaceId = (sub: string) => `me-${sub}`;

/** このスペースでの役割。管理者は共有フォルダならすべてオーナー扱い (マイファイルは本人だけ) */
export function roleIn(space: Space, sub: string, isAdmin: boolean): Role | null {
  const r = space.members[sub];
  if (r) return r;
  if (isAdmin && space.kind === 'shared') return 'owner';
  return null;
}

/** API Gateway の cognito:groups は配列のことも「[a b]」の文字列のこともある */
export function groupsFromClaim(claim: unknown): string[] {
  if (Array.isArray(claim)) return claim.map(String);
  if (typeof claim !== 'string') return [];
  return claim
    .replace(/^\[|\]$/g, '')
    .split(/[\s,]+/)
    .map((s) => s.replace(/^"|"$/g, ''))
    .filter(Boolean);
}

/**
 * ファイル名・フォルダ名を確かめて整える。エラーなら理由 (日本語) を投げる。
 * スラッシュや制御文字はダウンロード時のファイル名で問題になるので使えなくする
 */
export function cleanName(v: unknown): string {
  const s = (typeof v === 'string' ? v : '').normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!s) throw new Error('名前を入力してください');
  if (s.length > MAX_NAME) throw new Error(`名前は ${MAX_NAME} 文字までです`);
  // eslint-disable-next-line no-control-regex
  if (/[\\/\x00-\x1f\x7f]/.test(s)) throw new Error('名前に / \\ や制御文字は使えません');
  if (s === '.' || s === '..') throw new Error('この名前は使えません');
  return s;
}

/** 同じフォルダで同じ名前かを比べるための形 (大文字小文字・全角半角を区別しない) */
export const nameKey = (name: string) => name.normalize('NFKC').toLowerCase();

/** 名前が重なるときに「名前 (2).拡張子」の形で空いている名前を探す */
export function uniqueName(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map(nameKey));
  if (!used.has(nameKey(name))) return name;
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 2; i < 1000; i++) {
    const cand = `${base} (${i})${ext}`;
    if (!used.has(nameKey(cand))) return cand;
  }
  return `${base} (${Date.now()})${ext}`;
}

export const extOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

const IMAGE = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp'];
const VIDEO = ['mp4', 'm4v', 'webm', 'mov'];
const AUDIO = ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'flac'];
const TEXT = ['txt', 'md', 'csv', 'tsv', 'json', 'log', 'xml', 'yaml', 'yml', 'ini', 'conf', 'ts', 'tsx', 'js', 'jsx', 'py', 'sh', 'sql', 'css', 'html', 'htm', 'svg'];

/** ブラウザで表示できるか。SVG・HTML はスクリプトが入りうるので文字として表示する */
export function previewKind(name: string): PreviewKind {
  const e = extOf(name);
  if (IMAGE.includes(e)) return 'image';
  if (VIDEO.includes(e)) return 'video';
  if (AUDIO.includes(e)) return 'audio';
  if (e === 'pdf') return 'pdf';
  if (TEXT.includes(e)) return 'text';
  return null;
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac',
  pdf: 'application/pdf',
};

/** 表示するときに S3 から返させる Content-Type。文字のファイルは必ず text/plain にする (HTML として動かさない) */
export function inlineContentType(name: string): string | undefined {
  const k = previewKind(name);
  if (!k) return undefined;
  if (k === 'text') return 'text/plain; charset=utf-8';
  return MIME[extOf(name)];
}

/** ダウンロード時の Content-Disposition (日本語のファイル名も崩れないように) */
export function contentDisposition(name: string, inline: boolean): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** フォルダを target の中に動かしてよいか (自分自身や自分の中には動かせない) */
export function isInside(targetId: string, folderId: string, byId: Map<string, FsNode>): boolean {
  let cur: string | undefined = targetId;
  for (let i = 0; cur && i < 100; i++) {
    if (cur === folderId) return true;
    cur = byId.get(cur)?.parentId;
  }
  return false;
}

/** フォルダとその中身すべて (ごみ箱に入っていないもの) */
export function descendants(rootId: string, nodes: FsNode[]): FsNode[] {
  const children = new Map<string, FsNode[]>();
  for (const n of nodes) {
    if (n.deletedAt) continue;
    const list = children.get(n.parentId) ?? [];
    list.push(n);
    children.set(n.parentId, list);
  }
  const out: FsNode[] = [];
  const stack = [rootId];
  while (stack.length) {
    for (const c of children.get(stack.pop()!) ?? []) {
      out.push(c);
      if (c.type === 'folder') stack.push(c.id);
    }
  }
  return out;
}

/** 並べ順: フォルダが先、名前順 (数字は数の順) */
export const byName = (a: FsNode, b: FsNode) =>
  a.type !== b.type ? (a.type === 'folder' ? -1 : 1) : a.name.localeCompare(b.name, 'ja', { numeric: true });

export function formatBytes(n: number | undefined): string {
  if (n === undefined) return '';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** 共有の相手を確かめる。オーナーが 1 人もいなくならないようにする */
export function cleanMembers(v: unknown, allowed: Set<string>): Record<string, Role> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('共有の相手の形が正しくありません');
  const out: Record<string, Role> = {};
  for (const [sub, role] of Object.entries(v as Record<string, unknown>)) {
    if (role !== 'owner' && role !== 'editor' && role !== 'viewer') throw new Error('役割が正しくありません');
    if (!allowed.has(sub)) throw new Error('W-share を使えない人は共有の相手にできません');
    out[sub] = role;
  }
  if (Object.keys(out).length > 50) throw new Error('共有の相手は 50 人までです');
  if (!Object.values(out).includes('owner')) throw new Error('オーナーを 1 人以上にしてください');
  return out;
}
