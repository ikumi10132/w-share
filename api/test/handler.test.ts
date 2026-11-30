// API を通しで動かすテスト (DynamoDB・S3・Cognito はメモリ上のもの)
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { createCleanup } from '../src/cleanup.js';
import { createHandler } from '../src/handler.js';
import type { CreatedShareLink, FileVersion, FolderListing, FsNode, PublicFile, SearchHit, SpaceView, UploadTicket } from '../src/types.js';
import { directory, MemoryBlobs, MemoryStore } from './fakes.js';

const ALICE = 'sub-alice';
const BOB = 'sub-bob';
const CAROL = 'sub-carol'; // W-share を使えない人
const users = [
  { sub: ALICE, email: 'alice@example.com' },
  { sub: BOB, email: 'bob@example.com' },
];

let store: MemoryStore;
let blobs: MemoryBlobs;
let now: Date;
let handler: ReturnType<typeof createHandler>;

beforeEach(() => {
  store = new MemoryStore();
  blobs = new MemoryBlobs();
  now = new Date('2026-12-01T00:00:00Z');
  handler = createHandler({ store, blobs, dir: directory(users), now: () => now, maxUploadBytes: 1000, quotaBytes: 5000 });
});

interface Res<T> {
  status: number;
  body: T;
}

async function call<T = unknown>(
  who: string | null,
  routeKey: string,
  opts: { params?: Record<string, string>; body?: unknown; query?: Record<string, string>; groups?: string[] } = {},
): Promise<Res<T>> {
  const event = {
    routeKey,
    pathParameters: opts.params,
    queryStringParameters: opts.query,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    isBase64Encoded: false,
    requestContext: who ? { authorizer: { jwt: { claims: { sub: who, 'cognito:groups': opts.groups ?? ['app-w-share'] } } } } : {},
  } as unknown as APIGatewayProxyEventV2;
  const r = (await handler(event)) as APIGatewayProxyStructuredResultV2;
  return { status: r.statusCode!, body: JSON.parse(String(r.body)) as T };
}

async function upload(who: string, parentId: string, name: string, size = 100, replaceId?: string) {
  const t = await call<UploadTicket>(who, 'POST /uploads', { body: { parentId, name, size, replaceId } });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  blobs.put(`files/${t.body.fileId}`, size);
  const done = await call<FsNode>(who, 'POST /uploads/{id}/complete', { params: { id: t.body.fileId } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  return done.body;
}

async function sharedSpace(members: Record<string, string> = {}) {
  const r = await call<SpaceView>(ALICE, 'POST /spaces', { body: { name: 'チーム', members } });
  assert.equal(r.status, 201);
  return r.body;
}

test('W-share のグループがない人は使えない', async () => {
  const r = await call(CAROL, 'GET /spaces', { groups: ['app-kakeibo'] });
  assert.equal(r.status, 403);
  assert.equal((await call(null, 'GET /spaces')).status, 401);
});

test('マイファイルは初めて開いたときにでき、本人だけが見られる', async () => {
  const spaces = await call<SpaceView[]>(ALICE, 'GET /spaces');
  assert.equal(spaces.body.length, 1);
  assert.equal(spaces.body[0]!.kind, 'personal');
  assert.equal(spaces.body[0]!.id, `me-${ALICE}`);
  const file = await upload(ALICE, `me-${ALICE}`, 'メモ.txt');
  // 管理者でも他人のマイファイルは見られない
  assert.equal((await call(BOB, 'GET /folders/{id}', { params: { id: `me-${ALICE}` }, groups: ['admin'] })).status, 404);
  assert.equal((await call(BOB, 'GET /files/{id}/url', { params: { id: file.id } })).status, 404);
});

test('共有フォルダ: 役割ごとにできることが変わる', async () => {
  const space = await sharedSpace({ [BOB]: 'viewer' });
  assert.equal(space.myRole, 'owner');
  // Bob の一覧に出る
  const bobSpaces = await call<SpaceView[]>(BOB, 'GET /spaces');
  assert.deepEqual(bobSpaces.body.map((s) => [s.name, s.myRole]), [['マイファイル', 'owner'], ['チーム', 'viewer']]);

  const file = await upload(ALICE, space.id, '資料.pdf');
  // 見るだけの人はダウンロードできるが、アップロード・削除はできない
  assert.equal((await call(BOB, 'GET /files/{id}/url', { params: { id: file.id } })).status, 200);
  assert.equal((await call(BOB, 'POST /uploads', { body: { parentId: space.id, name: 'a.txt', size: 1 } })).status, 403);
  assert.equal((await call(BOB, 'DELETE /nodes/{id}', { params: { id: file.id } })).status, 403);
  // 共有相手の変更はオーナーだけ
  assert.equal((await call(BOB, 'PUT /spaces/{id}', { params: { id: space.id }, body: { members: { [BOB]: 'owner' } } })).status, 403);
  const up = await call<SpaceView>(ALICE, 'PUT /spaces/{id}', { params: { id: space.id }, body: { members: { [ALICE]: 'owner', [BOB]: 'editor' } } });
  assert.equal(up.status, 200);
  assert.equal((await call(BOB, 'DELETE /nodes/{id}', { params: { id: file.id } })).status, 200);
});

test('共有の相手: W-share を使えない人は入れられず、オーナーは必ず 1 人以上', async () => {
  assert.equal((await call(ALICE, 'POST /spaces', { body: { name: 'x', members: { [CAROL]: 'viewer' } } })).status, 400);
  const space = await sharedSpace();
  const r = await call<{ message: string }>(ALICE, 'PUT /spaces/{id}', { params: { id: space.id }, body: { members: { [BOB]: 'editor' } } });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /オーナー/);
});

test('管理者はすべての共有フォルダをオーナーとして扱える', async () => {
  const space = await sharedSpace();
  const r = await call<FolderListing>(BOB, 'GET /folders/{id}', { params: { id: space.id }, groups: ['admin'] });
  assert.equal(r.status, 200);
  assert.equal(r.body.space.myRole, 'owner');
});

test('フォルダ: 作成・同じ名前は作れない・パンくず', async () => {
  const space = await sharedSpace();
  const a = await call<FsNode>(ALICE, 'POST /folders', { body: { parentId: space.id, name: '2026年' } });
  assert.equal(a.status, 201);
  assert.equal((await call(ALICE, 'POST /folders', { body: { parentId: space.id, name: '２０２６年' } })).status, 409);
  const b = await call<FsNode>(ALICE, 'POST /folders', { body: { parentId: a.body.id, name: '請求書' } });
  const list = await call<FolderListing>(ALICE, 'GET /folders/{id}', { params: { id: b.body.id } });
  assert.deepEqual(list.body.path.map((n) => n.name), ['2026年', '請求書']);
  assert.equal((await call(ALICE, 'POST /folders', { body: { parentId: space.id, name: 'a/b' } })).status, 400);
});

test('アップロード: 同じ名前は (2) を付ける・大きさと容量の上限', async () => {
  const space = await sharedSpace();
  await upload(ALICE, space.id, 'a.txt');
  const second = await upload(ALICE, space.id, 'A.txt');
  assert.equal(second.name, 'A (2).txt');
  assert.equal((await call(ALICE, 'POST /uploads', { body: { parentId: space.id, name: 'big', size: 1001 } })).status, 400);
  for (let i = 0; i < 4; i++) await upload(ALICE, space.id, `f${i}`, 1000);
  const over = await call<{ message: string }>(ALICE, 'POST /uploads', { body: { parentId: space.id, name: 'x', size: 900 } });
  assert.equal(over.status, 400);
  assert.match(over.body.message, /容量/);
});

test('アップロード: 届いていないファイルや他人のアップロードは完了できない', async () => {
  const space = await sharedSpace({ [BOB]: 'editor' });
  const t = await call<UploadTicket>(ALICE, 'POST /uploads', { body: { parentId: space.id, name: 'a', size: 10 } });
  assert.equal((await call(ALICE, 'POST /uploads/{id}/complete', { params: { id: t.body.fileId } })).status, 400);
  blobs.put(`files/${t.body.fileId}`, 10);
  assert.equal((await call(BOB, 'POST /uploads/{id}/complete', { params: { id: t.body.fileId } })).status, 404);
  assert.equal((await call(ALICE, 'POST /uploads/{id}/complete', { params: { id: t.body.fileId } })).status, 200);
});

test('版の履歴: 上書きすると前の版が残り、戻せる', async () => {
  const space = await sharedSpace({ [BOB]: 'editor' });
  const file = await upload(ALICE, space.id, '計画.xlsx', 100);
  const v2 = await upload(BOB, space.id, '計画.xlsx', 200, file.id);
  assert.equal(v2.id, file.id);
  assert.equal(v2.size, 200);
  assert.equal(v2.updatedBy, BOB);
  const versions = await call<FileVersion[]>(ALICE, 'GET /files/{id}/versions', { params: { id: file.id } });
  assert.deepEqual(versions.body.map((v) => [v.size, v.by, v.current]), [[200, BOB, true], [100, ALICE, false]]);
  const old = versions.body[1]!.versionId;
  const restored = await call<FsNode>(ALICE, 'POST /files/{id}/versions/{versionId}/restore', { params: { id: file.id, versionId: old } });
  assert.equal(restored.body.size, 100);
  const after = await call<FileVersion[]>(ALICE, 'GET /files/{id}/versions', { params: { id: file.id } });
  assert.equal(after.body.length, 3);
});

test('ごみ箱: フォルダごと入れて元に戻す・完全に削除すると S3 からも消える', async () => {
  const space = await sharedSpace();
  const folder = (await call<FsNode>(ALICE, 'POST /folders', { body: { parentId: space.id, name: '写真' } })).body;
  const file = await upload(ALICE, folder.id, 'a.jpg');
  const del = await call<{ count: number }>(ALICE, 'DELETE /nodes/{id}', { params: { id: folder.id } });
  assert.equal(del.body.count, 2);
  assert.equal((await call<FolderListing>(ALICE, 'GET /folders/{id}', { params: { id: space.id } })).body.items.length, 0);
  assert.equal((await call(ALICE, 'GET /files/{id}/url', { params: { id: file.id } })).status, 404);
  assert.ok(store.nodes.get(file.id)!.ttl, '30 日後に自動で消える');
  // ごみ箱にはフォルダだけ出る。中のファイルだけは戻せない
  const trash = await call<FsNode[]>(ALICE, 'GET /spaces/{id}/trash', { params: { id: space.id } });
  assert.deepEqual(trash.body.map((n) => n.name), ['写真']);
  assert.equal((await call(ALICE, 'POST /nodes/{id}/restore', { params: { id: file.id } })).status, 400);

  // 同じ名前のフォルダができていたら (2) を付けて戻す
  await call(ALICE, 'POST /folders', { body: { parentId: space.id, name: '写真' } });
  const res = await call(ALICE, 'POST /nodes/{id}/restore', { params: { id: folder.id } });
  assert.equal(res.status, 200);
  const list = await call<FolderListing>(ALICE, 'GET /folders/{id}', { params: { id: space.id } });
  assert.deepEqual(list.body.items.map((n) => n.name).sort(), ['写真', '写真 (2)']);
  assert.equal(store.nodes.get(file.id)!.ttl, undefined);
  assert.equal((await call(ALICE, 'GET /files/{id}/url', { params: { id: file.id } })).status, 200);

  // 完全に削除 → DynamoDB Streams で S3 も消す
  await call(ALICE, 'DELETE /nodes/{id}', { params: { id: file.id } });
  const before = { ...Object.fromEntries(store.nodes) };
  assert.equal((await call(ALICE, 'DELETE /nodes/{id}/trash', { params: { id: file.id } })).status, 200);
  assert.ok(before[file.id] && !store.nodes.has(file.id));
  const cleanup = createCleanup(store, blobs);
  await cleanup({
    Records: [{ eventName: 'REMOVE', dynamodb: { OldImage: { PK: { S: `NODE#${file.id}` }, SK: { S: 'META' }, type: { S: 'file' } } } }],
  } as never);
  assert.equal(blobs.objects.has(`files/${file.id}`), false);
});

test('ごみ箱: 30 日を過ぎたものは出さない', async () => {
  const space = await sharedSpace();
  const file = await upload(ALICE, space.id, 'a.txt');
  await call(ALICE, 'DELETE /nodes/{id}', { params: { id: file.id } });
  now = new Date(now.getTime() + 31 * 86400_000);
  assert.equal((await call<FsNode[]>(ALICE, 'GET /spaces/{id}/trash', { params: { id: space.id } })).body.length, 0);
});

test('移動: 別のスペースへ (中身ごと)・自分の中には動かせない', async () => {
  const a = await sharedSpace({ [BOB]: 'editor' });
  const folder = (await call<FsNode>(ALICE, 'POST /folders', { body: { parentId: a.id, name: 'X' } })).body;
  const sub = (await call<FsNode>(ALICE, 'POST /folders', { body: { parentId: folder.id, name: 'Y' } })).body;
  const file = await upload(ALICE, sub.id, 'f.txt');
  assert.equal((await call(ALICE, 'PUT /nodes/{id}', { params: { id: folder.id }, body: { parentId: sub.id } })).status, 400);

  const mine = `me-${ALICE}`;
  const moved = await call<FsNode>(ALICE, 'PUT /nodes/{id}', { params: { id: folder.id }, body: { parentId: mine } });
  assert.equal(moved.status, 200);
  assert.equal(store.nodes.get(file.id)!.spaceId, mine);
  // Bob からはもう見えない
  assert.equal((await call(BOB, 'GET /files/{id}/url', { params: { id: file.id } })).status, 404);
  // Bob は編集できない場所には動かせない
  const f2 = await upload(BOB, a.id, 'g.txt');
  assert.equal((await call(BOB, 'PUT /nodes/{id}', { params: { id: f2.id }, body: { parentId: mine } })).status, 404);
});

test('名前の変更: 同じ名前があるときはエラー', async () => {
  const space = await sharedSpace();
  await upload(ALICE, space.id, 'a.txt');
  const b = await upload(ALICE, space.id, 'b.txt');
  assert.equal((await call(ALICE, 'PUT /nodes/{id}', { params: { id: b.id }, body: { name: 'A.TXT' } })).status, 409);
  const r = await call<FsNode>(ALICE, 'PUT /nodes/{id}', { params: { id: b.id }, body: { name: 'c.txt' } });
  assert.equal(r.body.name, 'c.txt');
});

test('共有リンク: ログインなしで開け、期限・停止・ごみ箱で使えなくなる', async () => {
  const space = await sharedSpace({ [BOB]: 'viewer' });
  const file = await upload(ALICE, space.id, '写真.jpg');
  assert.equal((await call(BOB, 'POST /files/{id}/links', { params: { id: file.id }, body: { days: 7 } })).status, 403);
  assert.equal((await call(ALICE, 'POST /files/{id}/links', { params: { id: file.id }, body: { days: 3 } })).status, 400);
  const link = (await call<CreatedShareLink>(ALICE, 'POST /files/{id}/links', { params: { id: file.id }, body: { days: 7 } })).body;
  assert.ok(link.token.length >= 30);
  assert.ok(![...store.links.values()].some((l) => JSON.stringify(l).includes(link.token)), 'トークンそのものは保存しない');

  const open = await call<PublicFile>(null, 'GET /public/{token}', { params: { token: link.token } });
  assert.equal(open.status, 200);
  assert.equal(open.body.name, '写真.jpg');
  assert.ok(open.body.previewUrl);
  assert.match(open.body.downloadUrl, /attachment/);
  const links = await call<{ downloads: number }[]>(ALICE, 'GET /files/{id}/links', { params: { id: file.id } });
  assert.equal(links.body[0]!.downloads, 1);

  assert.equal((await call(null, 'GET /public/{token}', { params: { token: 'x'.repeat(32) } })).status, 404);
  now = new Date(now.getTime() + 8 * 86400_000);
  assert.equal((await call(null, 'GET /public/{token}', { params: { token: link.token } })).status, 404);

  now = new Date('2026-12-01T00:00:00Z');
  const l2 = (await call<CreatedShareLink>(ALICE, 'POST /files/{id}/links', { params: { id: file.id }, body: { days: 1 } })).body;
  await call(ALICE, 'DELETE /nodes/{id}', { params: { id: file.id } });
  assert.equal((await call(null, 'GET /public/{token}', { params: { token: l2.token } })).status, 404);
  await call(ALICE, 'POST /nodes/{id}/restore', { params: { id: file.id } });
  assert.equal((await call(null, 'GET /public/{token}', { params: { token: l2.token } })).status, 200);
  await call(ALICE, 'DELETE /files/{id}/links/{linkId}', { params: { id: file.id, linkId: l2.id } });
  assert.equal((await call(null, 'GET /public/{token}', { params: { token: l2.token } })).status, 404);
});

test('表示用の URL: 文字のファイルは text/plain、表示できない種類は断る', async () => {
  const space = await sharedSpace();
  const html = await upload(ALICE, space.id, 'page.html');
  const r = await call<{ url: string }>(ALICE, 'GET /files/{id}/url', { params: { id: html.id }, query: { mode: 'inline' } });
  assert.match(decodeURIComponent(r.body.url), /t=text\/plain/);
  const zip = await upload(ALICE, space.id, 'a.zip');
  assert.equal((await call(ALICE, 'GET /files/{id}/url', { params: { id: zip.id }, query: { mode: 'inline' } })).status, 400);
});

test('検索: 見られるスペースだけ、場所つきで返す', async () => {
  const space = await sharedSpace({ [BOB]: 'viewer' });
  const folder = (await call<FsNode>(ALICE, 'POST /folders', { body: { parentId: space.id, name: '請求書' } })).body;
  await upload(ALICE, folder.id, '請求書_12月.pdf');
  await upload(ALICE, `me-${ALICE}`, '請求書_メモ.txt');
  const bob = await call<SearchHit[]>(BOB, 'GET /search', { query: { q: '請求書 12' } });
  assert.deepEqual(bob.body.map((h) => [h.node.name, h.spaceName, h.folderPath]), [['請求書_12月.pdf', 'チーム', '請求書']]);
  const alice = await call<SearchHit[]>(ALICE, 'GET /search', { query: { q: '請求書' } });
  assert.equal(alice.body.length, 3);
});

test('スペースの削除: 中身があると消せない', async () => {
  const space = await sharedSpace();
  const f = await upload(ALICE, space.id, 'a');
  assert.equal((await call(ALICE, 'DELETE /spaces/{id}', { params: { id: space.id } })).status, 400);
  await call(ALICE, 'DELETE /nodes/{id}', { params: { id: f.id } });
  assert.equal((await call(ALICE, 'DELETE /spaces/{id}', { params: { id: space.id } })).status, 400, 'ごみ箱にあっても消せない');
  await call(ALICE, 'DELETE /spaces/{id}/trash', { params: { id: space.id } });
  assert.equal((await call(ALICE, 'DELETE /spaces/{id}', { params: { id: space.id } })).status, 200);
  assert.equal((await call(ALICE, 'DELETE /spaces/{id}', { params: { id: `me-${ALICE}` } })).status, 400);
});

test('途中で止まったアップロードは、記録が消えたときに S3 からも消す', async () => {
  const space = await sharedSpace();
  const t = await call<UploadTicket>(ALICE, 'POST /uploads', { body: { parentId: space.id, name: 'a', size: 10 } });
  blobs.put(`files/${t.body.fileId}`, 10);
  const cleanup = createCleanup(store, blobs);
  await cleanup({
    Records: [{ eventName: 'REMOVE', dynamodb: { OldImage: { PK: { S: `UPLOAD#${t.body.fileId}` }, SK: { S: 'META' }, replace: { BOOL: false } } } }],
  } as never);
  assert.equal(blobs.objects.has(`files/${t.body.fileId}`), false);
  // 完了したアップロードは消さない
  const done = await upload(ALICE, space.id, 'b');
  await cleanup({
    Records: [{ eventName: 'REMOVE', dynamodb: { OldImage: { PK: { S: `UPLOAD#${done.id}` }, SK: { S: 'META' }, replace: { BOOL: false } } } }],
  } as never);
  assert.equal(blobs.objects.has(`files/${done.id}`), true);
});
