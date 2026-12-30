import { createHash, randomBytes } from 'node:crypto';
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyStructuredResultV2,
} from 'aws-lambda';
import { fileKey, s3Blobs, type Blobs } from './blobs.js';
import {
  ADMIN_GROUP,
  APP_GROUP,
  LINK_DAYS,
  TRASH_DAYS,
  atLeast,
  byName,
  cleanMembers,
  cleanName,
  contentDisposition,
  descendants,
  groupsFromClaim,
  inlineContentType,
  isInside,
  nameKey,
  personalSpaceId,
  previewKind,
  roleIn,
  uniqueName,
} from './logic.js';
import { dynamoStore, type LinkRecord, type Store } from './store.js';
import type {
  CreatedShareLink,
  FileVersion,
  FolderListing,
  FsNode,
  Me,
  PublicFile,
  Role,
  SearchHit,
  ShareLink,
  Space,
  SpaceView,
  UploadTicket,
  Usage,
} from './types.js';
import { cognitoDirectory, type Directory } from './users.js';

export interface Deps {
  store: Store;
  blobs: Blobs;
  dir: Directory;
  now?: () => Date;
  /** 1 ファイルの大きさの上限 (バイト) */
  maxUploadBytes: number;
  /** 1 つのスペースで使える容量 (バイト。ごみ箱の分も含む) */
  quotaBytes: number;
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const json = (statusCode: number, body: unknown): APIGatewayProxyStructuredResultV2 => ({
  statusCode,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  body: JSON.stringify(body),
});

function parseBody(event: APIGatewayProxyEventV2): Record<string, unknown> {
  if (!event.body) return {};
  const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  try {
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* 下でエラーにする */
  }
  throw new HttpError(400, '本文は JSON オブジェクトで送ってください');
}

/** 入力の確かめ (logic.ts) で投げたエラーを 400 にする */
function check<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, (e as Error).message);
  }
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const newId = (prefix: string) => `${prefix}${randomBytes(10).toString('base64url').replace(/[-_]/g, 'x')}`;
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const isSpaceId = (id: string) => id.startsWith('me-') || id.startsWith('s');
const NOT_FOUND = '見つかりません。削除されたか、見る権限がありません';

interface Ctx {
  sub: string;
  isAdmin: boolean;
  now: Date;
}

export function createHandler(deps: Deps) {
  const { store, blobs, dir } = deps;
  const clock = deps.now ?? (() => new Date());

  // ---------- 権限の確認 ----------

  /** スペースを読む。自分のマイファイルは初めて開いたときに作る */
  async function loadSpace(ctx: Ctx, id: string): Promise<Space | undefined> {
    const s = await store.getSpace(id);
    if (s || id !== personalSpaceId(ctx.sub)) return s;
    const space: Space = {
      id,
      kind: 'personal',
      name: 'マイファイル',
      description: '',
      members: { [ctx.sub]: 'owner' },
      createdAt: ctx.now.toISOString(),
      createdBy: ctx.sub,
    };
    await store.putSpace(space);
    return space;
  }

  /** 権限が足りなければエラー。見る権限もなければ「見つかりません」にする (あることを知らせない) */
  async function requireSpace(ctx: Ctx, id: string, need: Role): Promise<{ space: Space; role: Role }> {
    const space = await loadSpace(ctx, id);
    const role = space ? roleIn(space, ctx.sub, ctx.isAdmin) : null;
    if (!space || !role) throw new HttpError(404, NOT_FOUND);
    if (!atLeast(role, need)) throw new HttpError(403, need === 'owner' ? 'オーナーだけができる操作です' : '編集する権限がありません');
    return { space, role };
  }

  async function requireNode(ctx: Ctx, id: string, need: Role, opts: { deleted?: boolean } = {}) {
    const node = await store.getNode(id);
    if (!node || (!!node.deletedAt !== !!opts.deleted)) throw new HttpError(404, NOT_FOUND);
    const { space, role } = await requireSpace(ctx, node.spaceId, need);
    return { node, space, role };
  }

  async function requireFile(ctx: Ctx, id: string, need: Role) {
    const r = await requireNode(ctx, id, need);
    if (r.node.type !== 'file') throw new HttpError(400, 'ファイルではありません');
    return r;
  }

  /** 置き場所 (スペースの直下か、フォルダ) */
  async function requireParent(ctx: Ctx, parentId: string, need: Role): Promise<{ space: Space; folder: FsNode | null }> {
    if (!parentId) throw new HttpError(400, '置き場所を指定してください');
    if (isSpaceId(parentId)) return { space: (await requireSpace(ctx, parentId, need)).space, folder: null };
    const { node, space } = await requireNode(ctx, parentId, need);
    if (node.type !== 'folder') throw new HttpError(400, '置き場所はフォルダを指定してください');
    return { space, folder: node };
  }

  const view = (space: Space, ctx: Ctx): SpaceView => ({ ...space, myRole: roleIn(space, ctx.sub, ctx.isAdmin)! });

  async function pathOf(node: FsNode | null): Promise<FsNode[]> {
    const path: FsNode[] = [];
    let cur = node;
    for (let i = 0; cur && i < 50; i++) {
      path.unshift(cur);
      cur = isSpaceId(cur.parentId) ? null : ((await store.getNode(cur.parentId)) ?? null);
    }
    return path;
  }

  async function siblingNames(parentId: string, exceptId?: string): Promise<string[]> {
    return (await store.listChildren(parentId)).filter((n) => n.id !== exceptId).map((n) => n.name);
  }

  async function usage(spaceId: string): Promise<Usage> {
    const nodes = await store.listSpaceNodes(spaceId);
    const files = nodes.filter((n) => n.type === 'file');
    return {
      files: files.filter((n) => !n.deletedAt).length,
      bytes: files.reduce((s, n) => s + (n.size ?? 0), 0),
      quotaBytes: deps.quotaBytes,
    };
  }

  const trashTtl = (now: Date) => Math.floor(now.getTime() / 1000) + TRASH_DAYS * 86400;

  /** ごみ箱のうち、期限が過ぎていないもの (DynamoDB の自動削除は数日遅れることがある) */
  function trashRoots(nodes: FsNode[], now: Date): FsNode[] {
    const limit = now.getTime() - TRASH_DAYS * 86400_000;
    return nodes.filter((n) => n.deletedAt && n.trashRoot === n.id && Date.parse(n.deletedAt) > limit);
  }

  const publicLink = (l: LinkRecord): ShareLink => ({
    id: l.id,
    fileId: l.fileId,
    createdAt: l.createdAt,
    createdBy: l.createdBy,
    expiresAt: l.expiresAt,
    downloads: l.downloads,
  });

  async function fileUrl(node: FsNode, inline: boolean, expiresIn: number, versionId?: string) {
    const contentType = inline ? inlineContentType(node.name) : undefined;
    return blobs.downloadUrl(fileKey(node.id), {
      versionId,
      disposition: contentDisposition(node.name, inline && !!contentType),
      contentType,
      expiresIn,
    });
  }

  // ---------- 画面から使う API (W-SSO のログイン必須) ----------

  async function appRoute(event: APIGatewayProxyEventV2WithJWTAuthorizer, ctx: Ctx): Promise<APIGatewayProxyStructuredResultV2> {
    const p = event.pathParameters ?? {};
    const id = p.id ? decodeURIComponent(p.id) : '';
    const q = event.queryStringParameters ?? {};
    const { now } = ctx;

    switch (event.routeKey) {
      case 'GET /me': {
        const me = (await dir.list()).find((u) => u.sub === ctx.sub);
        return json(200, { sub: ctx.sub, email: me?.email ?? '', ...(me?.name ? { name: me.name } : {}), isAdmin: ctx.isAdmin } satisfies Me);
      }
      case 'GET /users':
        return json(200, await dir.list());

      // ---------- スペース ----------
      case 'GET /spaces': {
        const mine = (await loadSpace(ctx, personalSpaceId(ctx.sub)))!;
        const shared = (await store.listSharedSpaces())
          .filter((s) => roleIn(s, ctx.sub, ctx.isAdmin))
          .sort((a, b) => a.name.localeCompare(b.name, 'ja', { numeric: true }));
        return json(200, [mine, ...shared].map((s) => view(s, ctx)));
      }
      case 'POST /spaces': {
        const b = parseBody(event);
        const users = new Set((await dir.list()).map((u) => u.sub));
        const name = check(() => cleanName(b.name));
        const members = check(() => cleanMembers({ ...(b.members as object | undefined), [ctx.sub]: 'owner' }, users));
        const space: Space = {
          id: newId('s'),
          kind: 'shared',
          name,
          description: str(b.description, 500),
          members,
          createdAt: now.toISOString(),
          createdBy: ctx.sub,
        };
        await store.putSpace(space);
        return json(201, view(space, ctx));
      }
      case 'PUT /spaces/{id}': {
        const { space } = await requireSpace(ctx, id, 'owner');
        if (space.kind !== 'shared') throw new HttpError(400, 'マイファイルは変更できません');
        const b = parseBody(event);
        const users = new Set((await dir.list()).map((u) => u.sub));
        // 外された人やもう W-share を使えない人が残っていても、ほかの変更ができるようにする
        for (const sub of Object.keys(space.members)) users.add(sub);
        const next: Space = {
          ...space,
          name: b.name === undefined ? space.name : check(() => cleanName(b.name)),
          description: b.description === undefined ? space.description : str(b.description, 500),
          members: b.members === undefined ? space.members : check(() => cleanMembers(b.members, users)),
        };
        await store.putSpace(next);
        // 自分をオーナーから外した場合は、見る権限がなくなることもある
        return json(200, roleIn(next, ctx.sub, ctx.isAdmin) ? view(next, ctx) : { removed: true });
      }
      case 'DELETE /spaces/{id}': {
        const { space } = await requireSpace(ctx, id, 'owner');
        if (space.kind !== 'shared') throw new HttpError(400, 'マイファイルは削除できません');
        if ((await store.listSpaceNodes(id)).length) {
          throw new HttpError(400, '中にファイルやフォルダがあると削除できません。ごみ箱も空にしてください');
        }
        await store.deleteSpace(id);
        return json(200, { ok: true });
      }
      case 'GET /spaces/{id}/usage':
        await requireSpace(ctx, id, 'viewer');
        return json(200, await usage(id));

      // ---------- フォルダ ----------
      case 'GET /folders/{id}': {
        const { space, folder } = await requireParent(ctx, id, 'viewer');
        const items = (await store.listChildren(id)).sort(byName);
        return json(200, { space: view(space, ctx), folder, path: await pathOf(folder), items } satisfies FolderListing);
      }
      case 'POST /folders': {
        const b = parseBody(event);
        const parentId = str(b.parentId, 100);
        const { space } = await requireParent(ctx, parentId, 'editor');
        const name = check(() => cleanName(b.name));
        const taken = (await store.listChildren(parentId)).some((n) => nameKey(n.name) === nameKey(name));
        if (taken) throw new HttpError(409, `「${name}」はもうあります`);
        const t = now.toISOString();
        const node: FsNode = { id: newId('n'), type: 'folder', name, spaceId: space.id, parentId, createdAt: t, createdBy: ctx.sub, updatedAt: t, updatedBy: ctx.sub };
        await store.putNode(node);
        return json(201, node);
      }

      // ---------- アップロード (画面 → S3 に直接) ----------
      case 'POST /uploads': {
        const b = parseBody(event);
        const size = typeof b.size === 'number' && Number.isFinite(b.size) ? b.size : -1;
        if (size <= 0) throw new HttpError(400, '空のファイルはアップロードできません');
        if (size > deps.maxUploadBytes) {
          throw new HttpError(400, `1 つのファイルは ${Math.floor(deps.maxUploadBytes / 1024 ** 2)} MB までです`);
        }
        const name = check(() => cleanName(b.name));
        const replaceId = str(b.replaceId, 100);
        let fileId: string;
        let spaceId: string;
        let parentId: string;
        if (replaceId) {
          // 新しい版をアップロード (前の版は残る)
          const { node } = await requireFile(ctx, replaceId, 'editor');
          ({ id: fileId, spaceId, parentId } = node);
        } else {
          parentId = str(b.parentId, 100);
          spaceId = (await requireParent(ctx, parentId, 'editor')).space.id;
          fileId = newId('n');
        }
        const u = await usage(spaceId);
        if (u.bytes + size > u.quotaBytes) {
          throw new HttpError(400, `このスペースの容量 (${Math.floor(u.quotaBytes / 1024 ** 3)} GB) を超えます。いらないファイルを消し、ごみ箱を空にしてください`);
        }
        await store.putUpload({ fileId, spaceId, parentId, name, replace: !!replaceId, by: ctx.sub, createdAt: now.toISOString() });
        const post = await blobs.presignUpload(fileKey(fileId), deps.maxUploadBytes);
        return json(200, { fileId, ...post, maxBytes: deps.maxUploadBytes } satisfies UploadTicket);
      }
      case 'POST /uploads/{id}/complete': {
        const up = await store.getUpload(id);
        if (!up || up.by !== ctx.sub) throw new HttpError(404, 'アップロードが見つかりません。もう一度アップロードしてください');
        const head = await blobs.head(fileKey(id));
        if (!head) throw new HttpError(400, 'ファイルが届いていません。もう一度アップロードしてください');
        const t = now.toISOString();
        let node: FsNode;
        if (up.replace) {
          const { node: old } = await requireFile(ctx, id, 'editor');
          node = { ...old, size: head.size, updatedAt: t, updatedBy: ctx.sub };
        } else {
          // 権限がアップロードの間に外されていないか確かめ直す
          const { space } = await requireParent(ctx, up.parentId, 'editor');
          const name = uniqueName(up.name, await siblingNames(up.parentId));
          node = {
            id,
            type: 'file',
            name,
            spaceId: space.id,
            parentId: up.parentId,
            size: head.size,
            contentType: inlineContentType(name) ?? 'application/octet-stream',
            createdAt: t,
            createdBy: ctx.sub,
            updatedAt: t,
            updatedBy: ctx.sub,
          };
        }
        await store.putNode(node);
        await store.putVersionInfo(id, { versionId: head.versionId, by: ctx.sub, at: t });
        await store.deleteUpload(id);
        return json(200, node);
      }

      // ---------- フォルダ・ファイルの操作 ----------
      case 'GET /nodes/{id}': {
        const { node, space } = await requireNode(ctx, id, 'viewer');
        return json(200, { node, space: view(space, ctx), path: await pathOf(node) });
      }
      case 'PUT /nodes/{id}': {
        const { node, space } = await requireNode(ctx, id, 'editor');
        const b = parseBody(event);
        let next: FsNode = { ...node, updatedAt: now.toISOString(), updatedBy: ctx.sub };
        const targetId = b.parentId === undefined ? node.parentId : str(b.parentId, 100);
        const moving = targetId !== node.parentId;
        if (b.name !== undefined) next.name = check(() => cleanName(b.name));

        let moved: FsNode[] = [];
        if (moving) {
          const target = await requireParent(ctx, targetId, 'editor');
          if (node.type === 'folder' && target.folder) {
            const all = await store.listSpaceNodes(target.space.id);
            if (isInside(target.folder.id, node.id, new Map(all.map((n) => [n.id, n])))) {
              throw new HttpError(400, 'フォルダを自分自身の中には移動できません');
            }
          }
          next = { ...next, parentId: targetId, spaceId: target.space.id, name: uniqueName(next.name, await siblingNames(targetId, node.id)) };
          // ほかのスペースへ移すときは、中身もすべてそのスペースのものにする
          if (target.space.id !== space.id && node.type === 'folder') {
            moved = descendants(node.id, await store.listSpaceNodes(space.id)).map((n) => ({ ...n, spaceId: target.space.id }));
          }
        } else if (nameKey(next.name) !== nameKey(node.name) || next.name !== node.name) {
          const clash = (await siblingNames(node.parentId, node.id)).some((n) => nameKey(n) === nameKey(next.name));
          if (clash) throw new HttpError(409, `「${next.name}」はもうあります`);
        }
        for (const n of moved) await store.putNode(n);
        await store.putNode(next);
        return json(200, next);
      }
      case 'DELETE /nodes/{id}': {
        // ごみ箱へ。フォルダは中身も一緒に (30 日後に自動で消える)
        const { node } = await requireNode(ctx, id, 'editor');
        const t = now.toISOString();
        const ttl = trashTtl(now);
        const inside = node.type === 'folder' ? descendants(node.id, await store.listSpaceNodes(node.spaceId)) : [];
        for (const n of [node, ...inside]) await store.putNode({ ...n, deletedAt: t, deletedBy: ctx.sub, trashRoot: node.id }, ttl);
        return json(200, { ok: true, count: inside.length + 1 });
      }

      // ---------- ごみ箱 ----------
      case 'GET /spaces/{id}/trash': {
        await requireSpace(ctx, id, 'editor');
        const nodes = await store.listSpaceNodes(id);
        const roots = trashRoots(nodes, now).sort((a, b) => (a.deletedAt! < b.deletedAt! ? 1 : -1));
        return json(200, roots);
      }
      case 'POST /nodes/{id}/restore': {
        const { node } = await requireNode(ctx, id, 'editor', { deleted: true });
        if (node.trashRoot !== node.id) throw new HttpError(400, 'このファイルはフォルダごとごみ箱に入っています。フォルダを元に戻してください');
        const nodes = await store.listSpaceNodes(node.spaceId);
        // 元の場所がなくなっていたら、スペースの直下に戻す
        const parent = isSpaceId(node.parentId) ? null : nodes.find((n) => n.id === node.parentId);
        const parentId = parent && !parent.deletedAt ? parent.id : node.spaceId;
        const name = uniqueName(node.name, await siblingNames(parentId));
        for (const n of nodes.filter((x) => x.trashRoot === node.id)) {
          const { deletedAt: _d, deletedBy: _b, trashRoot: _r, ...rest } = n;
          await store.putNode(n.id === node.id ? { ...rest, parentId, name } : rest);
        }
        return json(200, { ok: true, parentId });
      }
      case 'DELETE /nodes/{id}/trash': {
        // ごみ箱から完全に削除 (S3 の中身は cleanup.ts が消す)
        const { node } = await requireNode(ctx, id, 'editor', { deleted: true });
        if (node.trashRoot !== node.id) throw new HttpError(400, 'フォルダごとごみ箱に入っています');
        const nodes = (await store.listSpaceNodes(node.spaceId)).filter((n) => n.trashRoot === node.id);
        for (const n of nodes) await store.deleteNode(n.id);
        return json(200, { ok: true });
      }
      case 'DELETE /spaces/{id}/trash': {
        await requireSpace(ctx, id, 'editor');
        const nodes = (await store.listSpaceNodes(id)).filter((n) => n.deletedAt);
        for (const n of nodes) await store.deleteNode(n.id);
        return json(200, { ok: true, count: nodes.length });
      }

      // ---------- ファイル: 表示・ダウンロード・版 ----------
      case 'GET /files/{id}/url': {
        const { node } = await requireFile(ctx, id, 'viewer');
        const inline = q.mode === 'inline';
        if (inline && !previewKind(node.name)) throw new HttpError(400, 'このファイルはブラウザで表示できません');
        return json(200, { url: await fileUrl(node, inline, 300, q.version || undefined) });
      }
      case 'GET /files/{id}/versions': {
        await requireFile(ctx, id, 'viewer');
        const [versions, info] = await Promise.all([blobs.listVersions(fileKey(id)), store.listVersionInfo(id)]);
        const by = new Map(info.map((v) => [v.versionId, v.by]));
        const list: FileVersion[] = versions
          .map((v) => ({ versionId: v.versionId, size: v.size, at: v.lastModified, by: by.get(v.versionId), current: v.isLatest }))
          .sort((a, b) => (a.at < b.at ? 1 : -1));
        return json(200, list);
      }
      case 'POST /files/{id}/versions/{versionId}/restore': {
        const { node } = await requireFile(ctx, id, 'editor');
        const versionId = decodeURIComponent(p.versionId ?? '');
        const v = (await blobs.listVersions(fileKey(id))).find((x) => x.versionId === versionId);
        if (!v) throw new HttpError(404, 'この版はもうありません');
        if (v.isLatest) throw new HttpError(400, 'いまの版です');
        const newVersion = await blobs.restoreVersion(fileKey(id), versionId);
        const t = now.toISOString();
        await store.putVersionInfo(id, { versionId: newVersion, by: ctx.sub, at: t });
        const next = { ...node, size: v.size, updatedAt: t, updatedBy: ctx.sub };
        await store.putNode(next);
        return json(200, next);
      }

      // ---------- 共有リンク (ログインしていない人にも渡せる) ----------
      case 'GET /files/{id}/links': {
        await requireFile(ctx, id, 'editor');
        const links = (await store.listLinks(id)).filter((l) => l.expiresAt > now.toISOString());
        return json(200, links.map(publicLink).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)));
      }
      case 'POST /files/{id}/links': {
        const { node } = await requireFile(ctx, id, 'editor');
        const days = Number(parseBody(event).days);
        if (!(LINK_DAYS as readonly number[]).includes(days)) throw new HttpError(400, `有効期限は ${LINK_DAYS.join('・')} 日から選んでください`);
        if ((await store.listLinks(id)).filter((l) => l.expiresAt > now.toISOString()).length >= 20) {
          throw new HttpError(400, '1 つのファイルの共有リンクは 20 個までです。使わないものを止めてください');
        }
        const token = randomBytes(24).toString('base64url');
        const hash = hashToken(token);
        const link: LinkRecord = {
          id: hash.slice(0, 16),
          hash,
          fileId: node.id,
          spaceId: node.spaceId,
          createdAt: now.toISOString(),
          createdBy: ctx.sub,
          expiresAt: new Date(now.getTime() + days * 86400_000).toISOString(),
          downloads: 0,
        };
        await store.putLink(link);
        return json(201, { ...publicLink(link), token } satisfies CreatedShareLink);
      }
      case 'DELETE /files/{id}/links/{linkId}': {
        await requireFile(ctx, id, 'editor');
        const link = (await store.listLinks(id)).find((l) => l.id === p.linkId);
        if (!link) throw new HttpError(404, 'リンクが見つかりません');
        await store.deleteLink(link.hash);
        return json(200, { ok: true });
      }

      // ---------- 検索 (見られるスペースのすべてから、名前で) ----------
      case 'GET /search': {
        const words = (q.q ?? '').normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
        if (!words.length) return json(200, []);
        const spaces = [(await loadSpace(ctx, personalSpaceId(ctx.sub)))!, ...(await store.listSharedSpaces())].filter((s) =>
          roleIn(s, ctx.sub, ctx.isAdmin),
        );
        const hits: SearchHit[] = [];
        for (const s of spaces) {
          const nodes = (await store.listSpaceNodes(s.id)).filter((n) => !n.deletedAt);
          const byId = new Map(nodes.map((n) => [n.id, n]));
          for (const n of nodes) {
            const key = nameKey(n.name);
            if (!words.every((w) => key.includes(w))) continue;
            const folders: string[] = [];
            for (let cur = byId.get(n.parentId), i = 0; cur && i < 50; cur = byId.get(cur.parentId), i++) folders.unshift(cur.name);
            hits.push({ node: n, spaceName: s.name, folderPath: folders.join(' / ') });
          }
        }
        hits.sort((a, b) => (a.node.updatedAt < b.node.updatedAt ? 1 : -1));
        return json(200, hits.slice(0, 100));
      }

      default:
        throw new HttpError(404, 'Not Found');
    }
  }

  // ---------- 共有リンクを開いた人 (ログインなし) ----------

  async function publicRoute(event: APIGatewayProxyEventV2, now: Date): Promise<APIGatewayProxyStructuredResultV2> {
    const token = decodeURIComponent(event.pathParameters?.token ?? '');
    const gone = new HttpError(404, 'このリンクは期限が切れたか、止められました');
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw gone;
    const hash = hashToken(token);
    const link = await store.getLink(hash);
    if (!link || link.expiresAt <= now.toISOString()) throw gone;
    const node = await store.getNode(link.fileId);
    if (!node || node.deletedAt || node.type !== 'file') throw gone;
    await store.countLinkUse(hash).catch(() => undefined);
    const body: PublicFile = {
      name: node.name,
      size: node.size ?? 0,
      contentType: node.contentType ?? 'application/octet-stream',
      expiresAt: link.expiresAt,
      downloadUrl: await fileUrl(node, false, 600),
      ...(previewKind(node.name) && { previewUrl: await fileUrl(node, true, 600) }),
    };
    return json(200, body);
  }

  /**
   * 画面に返してよいエラー文か。アプリが自分で投げた Error (日本語の説明) だけを返し、
   * AWS の SDK のエラー (アカウント ID や ARN が入ることがある) やプログラムの誤りは返さない
   */
  const publicMessage = (e: unknown) =>
    e instanceof Error && e.constructor === Error ? e.message : 'サーバーでエラーが発生しました。時間をおいてもう一度お試しください';

  return async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
    try {
      const now = clock();
      if (event.routeKey === 'GET /public/{token}') return await publicRoute(event, now);
      const claims = (event as APIGatewayProxyEventV2WithJWTAuthorizer).requestContext.authorizer?.jwt?.claims;
      const sub = typeof claims?.sub === 'string' ? claims.sub : undefined;
      if (!sub) throw new HttpError(401, 'ログインが必要です');
      const groups = groupsFromClaim(claims?.['cognito:groups']);
      const isAdmin = groups.includes(ADMIN_GROUP);
      if (!isAdmin && !groups.includes(APP_GROUP)) {
        throw new HttpError(403, 'W-share を使う権限がありません。ダッシュボード (apps.wakalabo.net) の管理者に追加してもらってください');
      }
      return await appRoute(event as APIGatewayProxyEventV2WithJWTAuthorizer, { sub, isAdmin, now });
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { message: e.message });
      console.error(e);
      return json(500, { message: publicMessage(e) });
    }
  };
}

let real: ReturnType<typeof createHandler> | undefined;

/** Lambda の入口 */
export const handler = (event: APIGatewayProxyEventV2) => {
  real ??= createHandler({
    store: dynamoStore(),
    blobs: s3Blobs(),
    dir: cognitoDirectory(),
    maxUploadBytes: Number(process.env.MAX_UPLOAD_MB ?? 1024) * 1024 ** 2,
    quotaBytes: Number(process.env.QUOTA_GB ?? 20) * 1024 ** 3,
  });
  return real(event);
};
