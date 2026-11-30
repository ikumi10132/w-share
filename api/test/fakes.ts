// テスト用: DynamoDB・S3・Cognito のかわりにメモリ上で動くもの
import type { BlobVersion, Blobs } from '../src/blobs.js';
import type { LinkRecord, Store, UploadRecord, VersionInfo } from '../src/store.js';
import type { FsNode, Space, UserInfo } from '../src/types.js';
import type { Directory } from '../src/users.js';

export class MemoryStore implements Store {
  spaces = new Map<string, Space>();
  nodes = new Map<string, FsNode & { ttl?: number }>();
  versions = new Map<string, VersionInfo[]>();
  uploads = new Map<string, UploadRecord>();
  links = new Map<string, LinkRecord>();

  async getSpace(id: string) {
    return structuredClone(this.spaces.get(id));
  }
  async putSpace(s: Space) {
    this.spaces.set(s.id, structuredClone(s));
  }
  async deleteSpace(id: string) {
    this.spaces.delete(id);
  }
  async listSharedSpaces() {
    return [...this.spaces.values()].filter((s) => s.kind === 'shared').map((s) => structuredClone(s));
  }
  async getNode(id: string) {
    const n = this.nodes.get(id);
    if (!n) return undefined;
    const { ttl: _t, ...rest } = structuredClone(n);
    return rest;
  }
  async putNode(n: FsNode, ttl?: number) {
    this.nodes.set(n.id, { ...structuredClone(n), ...(ttl && { ttl }) });
  }
  async deleteNode(id: string) {
    this.nodes.delete(id);
    this.versions.delete(id);
  }
  /** 本物と同じく ttl は返さない */
  private clean(n: FsNode & { ttl?: number }): FsNode {
    const { ttl: _t, ...rest } = structuredClone(n);
    return rest;
  }
  async listChildren(parentId: string) {
    return [...this.nodes.values()].filter((n) => n.parentId === parentId && !n.deletedAt).map((n) => this.clean(n));
  }
  async listSpaceNodes(spaceId: string) {
    return [...this.nodes.values()].filter((n) => n.spaceId === spaceId).map((n) => this.clean(n));
  }
  async putVersionInfo(fileId: string, v: VersionInfo) {
    this.versions.set(fileId, [...(this.versions.get(fileId) ?? []), v]);
  }
  async listVersionInfo(fileId: string) {
    return structuredClone(this.versions.get(fileId) ?? []);
  }
  async putUpload(u: UploadRecord) {
    this.uploads.set(u.fileId, structuredClone(u));
  }
  async getUpload(fileId: string) {
    return structuredClone(this.uploads.get(fileId));
  }
  async deleteUpload(fileId: string) {
    this.uploads.delete(fileId);
  }
  async putLink(l: LinkRecord) {
    this.links.set(l.hash, structuredClone(l));
  }
  async getLink(hash: string) {
    return structuredClone(this.links.get(hash));
  }
  async listLinks(fileId: string) {
    return [...this.links.values()].filter((l) => l.fileId === fileId).map((l) => structuredClone(l));
  }
  async deleteLink(hash: string) {
    this.links.delete(hash);
  }
  async countLinkUse(hash: string) {
    const l = this.links.get(hash);
    if (l) l.downloads++;
  }
}

/** S3 のかわり。アップロードはテストから put で入れる */
export class MemoryBlobs implements Blobs {
  objects = new Map<string, BlobVersion[]>();
  private seq = 0;

  put(key: string, size: number) {
    const list = (this.objects.get(key) ?? []).map((v) => ({ ...v, isLatest: false }));
    const v = { versionId: `v${++this.seq}`, size, lastModified: new Date(Date.UTC(2026, 0, 1, 0, 0, this.seq)).toISOString(), isLatest: true };
    this.objects.set(key, [...list, v]);
    return v.versionId;
  }
  async presignUpload(key: string) {
    return { url: 'https://bucket.example/', fields: { key } };
  }
  async head(key: string) {
    const v = this.objects.get(key)?.find((x) => x.isLatest);
    return v && { size: v.size, versionId: v.versionId };
  }
  async downloadUrl(key: string, o: { versionId?: string; disposition: string; contentType?: string }) {
    return `https://bucket.example/${key}?v=${o.versionId ?? ''}&d=${encodeURIComponent(o.disposition)}&t=${encodeURIComponent(o.contentType ?? '')}`;
  }
  async listVersions(key: string) {
    return structuredClone(this.objects.get(key) ?? []);
  }
  async restoreVersion(key: string, versionId: string) {
    const v = this.objects.get(key)!.find((x) => x.versionId === versionId)!;
    return this.put(key, v.size);
  }
  async deleteAll(key: string) {
    this.objects.delete(key);
  }
}

export const directory = (users: UserInfo[]): Directory => ({ list: async () => users });
