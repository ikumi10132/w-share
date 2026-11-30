// DynamoDB から項目が消えたときに動く (DynamoDB Streams)。S3 の中身を消して、ファイルの記録と中身をそろえる。
// - ファイル (NODE#<id> / META) が消えた: ごみ箱の 30 日が過ぎた (TTL) か「完全に削除」した → すべての版を消す。版の記録と共有リンクも消す
// - アップロード中の記録 (UPLOAD#<id>) が 1 日で消えたのに、ファイルができていない → 途中で止まったので中身を消す
// 定期実行 (EventBridge) を置かずに済み、消し忘れもない
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { AttributeValue, DynamoDBStreamEvent } from 'aws-lambda';
import { fileKey, s3Blobs, type Blobs } from './blobs.js';
import { dynamoStore, type Store } from './store.js';

export function createCleanup(store: Store, blobs: Blobs) {
  return async function cleanup(event: DynamoDBStreamEvent): Promise<void> {
    for (const r of event.Records) {
      if (r.eventName !== 'REMOVE' || !r.dynamodb?.OldImage) continue;
      const old = unmarshall(r.dynamodb.OldImage as Record<string, AttributeValue> as never) as Record<string, unknown>;
      const pk = String(old.PK ?? '');
      const sk = String(old.SK ?? '');
      if (sk !== 'META') continue;

      if (pk.startsWith('NODE#') && old.type === 'file') {
        const id = pk.slice('NODE#'.length);
        // 元に戻したあとなどで、同じ id のファイルがまたあれば消さない
        if (await store.getNode(id)) continue;
        await blobs.deleteAll(fileKey(id));
        await store.deleteNode(id); // 残っている版の記録
        for (const l of await store.listLinks(id)) await store.deleteLink(l.hash);
        console.log('cleanup: file removed', id);
      } else if (pk.startsWith('UPLOAD#') && old.replace !== true) {
        const id = pk.slice('UPLOAD#'.length);
        if (await store.getNode(id)) continue; // アップロードが終わった (記録は画面からの完了で消した)
        await blobs.deleteAll(fileKey(id));
        console.log('cleanup: unfinished upload removed', id);
      }
    }
  };
}

let real: ReturnType<typeof createCleanup> | undefined;

export const handler = (event: DynamoDBStreamEvent) => {
  real ??= createCleanup(dynamoStore(), s3Blobs());
  return real(event);
};
