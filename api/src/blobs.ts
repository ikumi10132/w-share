// ファイルの中身 (S3)。画面と S3 は署名付き URL で直接やりとりし、Lambda は中身を通さない (速く、費用も少ない)。
// バケットはバージョニングを有効にしていて、同じキーに上書きすると前の版が残る (版の履歴)。
import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  NotFound,
  S3Client,
} from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface BlobVersion {
  versionId: string;
  size: number;
  lastModified: string;
  isLatest: boolean;
}

export interface DownloadOptions {
  versionId?: string;
  /** Content-Disposition */
  disposition: string;
  /** 返させる Content-Type (表示するとき) */
  contentType?: string;
  /** URL の有効秒数 */
  expiresIn: number;
}

export interface Blobs {
  /** ブラウザから直接アップロードするための POST の宛先とフォームの値。大きさの上限を S3 が確かめる */
  presignUpload(key: string, maxBytes: number): Promise<{ url: string; fields: Record<string, string> }>;
  head(key: string): Promise<{ size: number; versionId: string } | undefined>;
  downloadUrl(key: string, o: DownloadOptions): Promise<string>;
  listVersions(key: string): Promise<BlobVersion[]>;
  /** 前の版をコピーして、いちばん新しい版にする。新しい版の id を返す */
  restoreVersion(key: string, versionId: string): Promise<string>;
  /** すべての版を消す (完全に削除) */
  deleteAll(key: string): Promise<void>;
}

export const fileKey = (fileId: string) => `files/${fileId}`;

export function s3Blobs(bucket = process.env.BUCKET_NAME ?? ''): Blobs {
  const s3 = new S3Client({});

  async function versionsAndMarkers(key: string) {
    const out: { Key: string; VersionId: string }[] = [];
    const versions: BlobVersion[] = [];
    let KeyMarker: string | undefined;
    let VersionIdMarker: string | undefined;
    do {
      const r = await s3.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: key, KeyMarker, VersionIdMarker }));
      for (const v of r.Versions ?? []) {
        if (v.Key !== key || !v.VersionId) continue;
        out.push({ Key: key, VersionId: v.VersionId });
        versions.push({ versionId: v.VersionId, size: v.Size ?? 0, lastModified: (v.LastModified ?? new Date()).toISOString(), isLatest: !!v.IsLatest });
      }
      for (const m of r.DeleteMarkers ?? []) if (m.Key === key && m.VersionId) out.push({ Key: key, VersionId: m.VersionId });
      KeyMarker = r.IsTruncated ? r.NextKeyMarker : undefined;
      VersionIdMarker = r.IsTruncated ? r.NextVersionIdMarker : undefined;
    } while (KeyMarker);
    return { all: out, versions };
  }

  return {
    async presignUpload(key, maxBytes) {
      const { url, fields } = await createPresignedPost(s3, {
        Bucket: bucket,
        Key: key,
        Conditions: [['content-length-range', 1, maxBytes]],
        Expires: 3600,
      });
      return { url, fields };
    },
    async head(key) {
      try {
        const r = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return { size: r.ContentLength ?? 0, versionId: r.VersionId ?? 'null' };
      } catch (e) {
        if (e instanceof NotFound || (e as { name?: string }).name === 'NotFound') return undefined;
        throw e;
      }
    },
    downloadUrl(key, o) {
      return getSignedUrl(
        s3,
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
          VersionId: o.versionId,
          ResponseContentDisposition: o.disposition,
          ResponseContentType: o.contentType ?? 'application/octet-stream',
          ResponseCacheControl: 'private, max-age=300',
        }),
        { expiresIn: o.expiresIn },
      );
    },
    async listVersions(key) {
      return (await versionsAndMarkers(key)).versions;
    },
    async restoreVersion(key, versionId) {
      const r = await s3.send(
        new CopyObjectCommand({ Bucket: bucket, Key: key, CopySource: `${bucket}/${encodeURIComponent(key)}?versionId=${encodeURIComponent(versionId)}` }),
      );
      return r.VersionId ?? 'null';
    },
    async deleteAll(key) {
      const { all } = await versionsAndMarkers(key);
      for (let i = 0; i < all.length; i += 1000) {
        await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: all.slice(i, i + 1000), Quiet: true } }));
      }
    },
  };
}
