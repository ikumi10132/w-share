// データの置き場所 (DynamoDB)。テストではメモリ上の実装 (test/fakes.ts) に差し替える。
//
// 1 つのテーブルに、次の形で入れる:
//   SPACE#<id>  / META        スペース (共有フォルダ・マイファイル)。共有フォルダは GSI1 (SPACES) で一覧
//   NODE#<id>   / META        フォルダ・ファイル。GSI1 (PARENT#<親>) で中身の一覧 (ごみ箱のものは外す)、GSI2 (SPACE#<id>) でスペースの全部
//   NODE#<id>   / V#<版>      ファイルの版を誰がアップロードしたか
//   UPLOAD#<id> / META        アップロード中 (1 日で消える。消えたときにファイルがなければ S3 の中身を消す)
//   LINK#<hash> / META        共有リンク (トークンはハッシュだけ保存)。GSI1 (LINKS#<ファイル>) で一覧
// ttl を入れた項目は DynamoDB が自動で消す (ごみ箱の 30 日・共有リンクの期限)。消えたら cleanup.ts が S3 の中身を消す
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
  type QueryCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { nameKey } from './logic.js';
import type { FsNode, ShareLink, Space } from './types.js';

export interface UploadRecord {
  fileId: string;
  spaceId: string;
  parentId: string;
  name: string;
  /** 既存のファイルの新しい版か */
  replace: boolean;
  by: string;
  createdAt: string;
}

export interface LinkRecord extends ShareLink {
  hash: string;
  spaceId: string;
}

export interface VersionInfo {
  versionId: string;
  by: string;
  at: string;
}

export interface Store {
  getSpace(id: string): Promise<Space | undefined>;
  putSpace(s: Space): Promise<void>;
  deleteSpace(id: string): Promise<void>;
  listSharedSpaces(): Promise<Space[]>;

  getNode(id: string): Promise<FsNode | undefined>;
  /** ttl (UNIX 秒) を付けると、その時に DynamoDB が消す (ごみ箱) */
  putNode(n: FsNode, ttl?: number): Promise<void>;
  /** ファイル・フォルダと、その版の記録を消す */
  deleteNode(id: string): Promise<void>;
  /** フォルダの中身 (ごみ箱のものは含まない) */
  listChildren(parentId: string): Promise<FsNode[]>;
  /** スペースのすべて (ごみ箱のものも含む) */
  listSpaceNodes(spaceId: string): Promise<FsNode[]>;

  putVersionInfo(fileId: string, v: VersionInfo): Promise<void>;
  listVersionInfo(fileId: string): Promise<VersionInfo[]>;

  putUpload(u: UploadRecord): Promise<void>;
  getUpload(fileId: string): Promise<UploadRecord | undefined>;
  deleteUpload(fileId: string): Promise<void>;

  putLink(l: LinkRecord): Promise<void>;
  getLink(hash: string): Promise<LinkRecord | undefined>;
  listLinks(fileId: string): Promise<LinkRecord[]>;
  deleteLink(hash: string): Promise<void>;
  /** 開かれた回数を 1 増やす */
  countLinkUse(hash: string): Promise<void>;
}

const strip = <T>(item: Record<string, unknown> | undefined): T | undefined => {
  if (!item) return undefined;
  const { PK: _pk, SK: _sk, gsi1pk: _a, gsi1sk: _b, gsi2pk: _c, gsi2sk: _d, ttl: _t, ...rest } = item;
  return rest as T;
};

export function dynamoStore(table = process.env.TABLE_NAME ?? ''): Store {
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });

  async function queryAll(input: Omit<QueryCommandInput, 'TableName'>): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const r = await doc.send(new QueryCommand({ TableName: table, ...input, ExclusiveStartKey }));
      out.push(...(r.Items ?? []));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }
  const get = async (PK: string, SK = 'META') => (await doc.send(new GetCommand({ TableName: table, Key: { PK, SK } }))).Item;
  const del = (PK: string, SK = 'META') => doc.send(new DeleteCommand({ TableName: table, Key: { PK, SK } }));
  const gsi = (index: 'gsi1' | 'gsi2', pk: string) =>
    queryAll({ IndexName: index, KeyConditionExpression: `${index}pk = :pk`, ExpressionAttributeValues: { ':pk': pk } });

  return {
    getSpace: async (id) => strip<Space>(await get(`SPACE#${id}`)),
    putSpace: async (s) => {
      await doc.send(
        new PutCommand({
          TableName: table,
          Item: { PK: `SPACE#${s.id}`, SK: 'META', ...(s.kind === 'shared' && { gsi1pk: 'SPACES', gsi1sk: nameKey(s.name) }), ...s },
        }),
      );
    },
    deleteSpace: async (id) => {
      await del(`SPACE#${id}`);
    },
    listSharedSpaces: async () => (await gsi('gsi1', 'SPACES')).map((i) => strip<Space>(i)!),

    getNode: async (id) => strip<FsNode>(await get(`NODE#${id}`)),
    putNode: async (n, ttl) => {
      await doc.send(
        new PutCommand({
          TableName: table,
          Item: {
            PK: `NODE#${n.id}`,
            SK: 'META',
            // ごみ箱のものはフォルダの一覧に出さない (GSI1 に入れない)
            ...(!n.deletedAt && { gsi1pk: `PARENT#${n.parentId}`, gsi1sk: `${n.type}#${nameKey(n.name)}` }),
            gsi2pk: `SPACE#${n.spaceId}`,
            gsi2sk: n.id,
            ...(ttl && { ttl }),
            ...n,
          },
        }),
      );
    },
    deleteNode: async (id) => {
      const items = await queryAll({ KeyConditionExpression: 'PK = :pk', ExpressionAttributeValues: { ':pk': `NODE#${id}` } });
      for (let i = 0; i < items.length; i += 25) {
        await doc.send(
          new BatchWriteCommand({
            RequestItems: { [table]: items.slice(i, i + 25).map((it) => ({ DeleteRequest: { Key: { PK: it.PK, SK: it.SK } } })) },
          }),
        );
      }
    },
    listChildren: async (parentId) => (await gsi('gsi1', `PARENT#${parentId}`)).map((i) => strip<FsNode>(i)!),
    listSpaceNodes: async (spaceId) => (await gsi('gsi2', `SPACE#${spaceId}`)).map((i) => strip<FsNode>(i)!),

    putVersionInfo: async (fileId, v) => {
      await doc.send(new PutCommand({ TableName: table, Item: { PK: `NODE#${fileId}`, SK: `V#${v.versionId}`, ...v } }));
    },
    listVersionInfo: async (fileId) =>
      (
        await queryAll({
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :v)',
          ExpressionAttributeValues: { ':pk': `NODE#${fileId}`, ':v': 'V#' },
        })
      ).map((i) => strip<VersionInfo>(i)!),

    putUpload: async (u) => {
      const ttl = Math.floor(Date.parse(u.createdAt) / 1000) + 24 * 3600;
      await doc.send(new PutCommand({ TableName: table, Item: { PK: `UPLOAD#${u.fileId}`, SK: 'META', ttl, ...u } }));
    },
    getUpload: async (fileId) => strip<UploadRecord>(await get(`UPLOAD#${fileId}`)),
    deleteUpload: async (fileId) => {
      await del(`UPLOAD#${fileId}`);
    },

    putLink: async (l) => {
      const ttl = Math.floor(Date.parse(l.expiresAt) / 1000) + 24 * 3600;
      await doc.send(
        new PutCommand({ TableName: table, Item: { PK: `LINK#${l.hash}`, SK: 'META', gsi1pk: `LINKS#${l.fileId}`, gsi1sk: l.createdAt, ttl, ...l } }),
      );
    },
    getLink: async (hash) => strip<LinkRecord>(await get(`LINK#${hash}`)),
    listLinks: async (fileId) => (await gsi('gsi1', `LINKS#${fileId}`)).map((i) => strip<LinkRecord>(i)!),
    deleteLink: async (hash) => {
      await del(`LINK#${hash}`);
    },
    countLinkUse: async (hash) => {
      await doc.send(
        new UpdateCommand({
          TableName: table,
          Key: { PK: `LINK#${hash}`, SK: 'META' },
          UpdateExpression: 'ADD downloads :one',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeValues: { ':one': 1 },
        }),
      );
    },
  };
}
