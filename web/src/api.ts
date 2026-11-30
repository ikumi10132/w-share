import type {
  CreatedShareLink,
  FileVersion,
  FolderListing,
  FsNode,
  Me,
  PublicFile,
  SearchHit,
  ShareLink,
  SpaceView,
  UploadTicket,
  Usage,
  UserInfo,
} from '../../api/src/types';
import { getAccessToken } from './auth';
import { getConfig } from './config';

export class AuthError extends Error {}

async function call<T>(path: string, init?: RequestInit, auth = true): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (auth) {
    const token = await getAccessToken();
    if (!token) throw new AuthError('ログインが必要です');
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${getConfig().apiUrl}${path}`, { ...init, headers });
  if (res.status === 401 && auth) throw new AuthError('ログインの有効期限が切れました');
  const body = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) throw new Error(body.message ?? `エラーが発生しました (${res.status})`);
  return body;
}

const send = <T>(method: string, path: string, body?: unknown) =>
  call<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
const enc = encodeURIComponent;

export const api = {
  me: () => call<Me>('/me'),
  users: () => call<UserInfo[]>('/users'),

  spaces: () => call<SpaceView[]>('/spaces'),
  createSpace: (b: { name: string; description: string; members: Record<string, string> }) => send<SpaceView>('POST', '/spaces', b),
  updateSpace: (id: string, b: { name?: string; description?: string; members?: Record<string, string> }) =>
    send<SpaceView | { removed: true }>('PUT', `/spaces/${enc(id)}`, b),
  deleteSpace: (id: string) => send<{ ok: true }>('DELETE', `/spaces/${enc(id)}`),
  usage: (id: string) => call<Usage>(`/spaces/${enc(id)}/usage`),

  folder: (id: string) => call<FolderListing>(`/folders/${enc(id)}`),
  createFolder: (parentId: string, name: string) => send<FsNode>('POST', '/folders', { parentId, name }),

  node: (id: string) => call<{ node: FsNode; space: SpaceView; path: FsNode[] }>(`/nodes/${enc(id)}`),
  updateNode: (id: string, b: { name?: string; parentId?: string }) => send<FsNode>('PUT', `/nodes/${enc(id)}`, b),
  trashNode: (id: string) => send<{ ok: true; count: number }>('DELETE', `/nodes/${enc(id)}`),

  trash: (spaceId: string) => call<FsNode[]>(`/spaces/${enc(spaceId)}/trash`),
  restore: (id: string) => send<{ ok: true; parentId: string }>('POST', `/nodes/${enc(id)}/restore`),
  purge: (id: string) => send<{ ok: true }>('DELETE', `/nodes/${enc(id)}/trash`),
  emptyTrash: (spaceId: string) => send<{ ok: true; count: number }>('DELETE', `/spaces/${enc(spaceId)}/trash`),

  fileUrl: (id: string, mode: 'inline' | 'download', version?: string) =>
    call<{ url: string }>(`/files/${enc(id)}/url?mode=${mode}${version ? `&version=${enc(version)}` : ''}`),
  versions: (id: string) => call<FileVersion[]>(`/files/${enc(id)}/versions`),
  restoreVersion: (id: string, versionId: string) => send<FsNode>('POST', `/files/${enc(id)}/versions/${enc(versionId)}/restore`),

  links: (id: string) => call<ShareLink[]>(`/files/${enc(id)}/links`),
  createLink: (id: string, days: number) => send<CreatedShareLink>('POST', `/files/${enc(id)}/links`, { days }),
  deleteLink: (id: string, linkId: string) => send<{ ok: true }>('DELETE', `/files/${enc(id)}/links/${enc(linkId)}`),

  search: (q: string) => call<SearchHit[]>(`/search?q=${enc(q)}`),

  /** 共有リンク (ログインなし) */
  publicFile: (token: string) => call<PublicFile>(`/public/${enc(token)}`, undefined, false),
};

/** 共有リンクの URL (画面の /s/<トークン>) */
export const shareUrl = (token: string) => `${location.origin}/s/${token}`;

/**
 * ファイルを S3 に直接アップロードする。replaceId を渡すと、そのファイルの新しい版にする。
 * onProgress は 0〜1。signal で取り消せる
 */
export async function uploadFile(
  file: File,
  target: { parentId: string; replaceId?: string },
  onProgress: (ratio: number) => void,
  signal?: AbortSignal,
): Promise<FsNode> {
  const ticket = await send<UploadTicket>('POST', '/uploads', { ...target, name: file.name, size: file.size });
  const form = new FormData();
  for (const [k, v] of Object.entries(ticket.fields)) form.append(k, v);
  form.append('file', file);
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', ticket.url);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`アップロードできませんでした (${xhr.status})`)));
    xhr.onerror = () => reject(new Error('アップロードできませんでした。通信を確かめてください'));
    xhr.onabort = () => reject(new DOMException('取り消しました', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(form);
  });
  onProgress(1);
  return send<FsNode>('POST', `/uploads/${enc(ticket.fileId)}/complete`);
}

/** 署名付き URL でダウンロードを始める (ファイル名は S3 が付ける) */
export async function download(id: string, version?: string) {
  const { url } = await api.fileUrl(id, 'download', version);
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
