// API と画面で共有する型

/** 共有フォルダでの役割。owner: 共有相手の設定・削除もできる / editor: ファイルの追加・変更・削除 / viewer: 見る・ダウンロードだけ */
export type Role = 'owner' | 'editor' | 'viewer';
export const ROLES: Role[] = ['owner', 'editor', 'viewer'];
export const ROLE_LABELS: Record<Role, string> = { owner: 'オーナー', editor: '編集できる', viewer: '見るだけ' };

/**
 * スペース = いちばん上のフォルダ。共有相手 (members) はスペースごとに決め、中のフォルダ・ファイルはそれに従う。
 * personal: その人だけの「マイファイル」(id は me-<sub>)。shared: 共有フォルダ
 */
export interface Space {
  id: string;
  kind: 'personal' | 'shared';
  name: string;
  description: string;
  /** W-SSO の sub → 役割 */
  members: Record<string, Role>;
  createdAt: string;
  createdBy: string;
}

export interface SpaceView extends Space {
  myRole: Role;
}

export type NodeType = 'file' | 'folder';

/** フォルダまたはファイル */
export interface FsNode {
  id: string;
  type: NodeType;
  name: string;
  spaceId: string;
  /** 親フォルダの id。スペースの直下はスペースの id */
  parentId: string;
  /** ファイルの大きさ (バイト) */
  size?: number;
  contentType?: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  /** ごみ箱に入れた日時 */
  deletedAt?: string;
  deletedBy?: string;
  /** 一緒にごみ箱に入れたものの元 (フォルダを消すと中身も同じ id になる)。ごみ箱にはこれが自分の id のものだけ出す */
  trashRoot?: string;
}

export interface FolderListing {
  space: SpaceView;
  /** 開いているフォルダ (スペースの直下なら null) */
  folder: FsNode | null;
  /** スペースの直下から開いているフォルダまで */
  path: FsNode[];
  items: FsNode[];
}

export interface FileVersion {
  versionId: string;
  size: number;
  at: string;
  /** アップロードした人の sub */
  by?: string;
  current: boolean;
}

export interface ShareLink {
  id: string;
  fileId: string;
  createdAt: string;
  createdBy: string;
  expiresAt: string;
  /** 開かれた回数 */
  downloads: number;
}

/** 作った直後だけ返す (トークンはハッシュしか保存しないので、あとからは見られない) */
export interface CreatedShareLink extends ShareLink {
  token: string;
}

/** ログインしていない人が共有リンクを開いたときに返す */
export interface PublicFile {
  name: string;
  size: number;
  contentType: string;
  expiresAt: string;
  /** ダウンロード用の URL (数分で切れる) */
  downloadUrl: string;
  /** ブラウザで表示できる種類なら、表示用の URL */
  previewUrl?: string;
}

export interface UserInfo {
  sub: string;
  email: string;
  /** 表示名 (W-SSO で設定したとき) */
  name?: string;
}

export interface Me {
  sub: string;
  email: string;
  name?: string;
  isAdmin: boolean;
}

export interface UploadTicket {
  fileId: string;
  /** S3 の POST 先 */
  url: string;
  /** フォームに入れる値 (この順で送り、最後に file) */
  fields: Record<string, string>;
  maxBytes: number;
}

export interface SearchHit {
  node: FsNode;
  spaceName: string;
  /** 例「資料 / 2026」 */
  folderPath: string;
}

export interface Usage {
  files: number;
  bytes: number;
  quotaBytes: number;
}

/** プレビューの種類 (画面がどう表示するか) */
export type PreviewKind = 'image' | 'video' | 'audio' | 'pdf' | 'text' | null;
