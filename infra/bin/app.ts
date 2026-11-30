import * as cdk from 'aws-cdk-lib';
import { WShareStack } from '../lib/w-share-stack.js';

const app = new cdk.App();
const num = (v: unknown, d: number) => (v === undefined || v === '' ? d : Number(v));

// 画面・API・ファイル置き場。CloudShell からデプロイする (README 参照)
const stack = new WShareStack(app, 'WShare', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    // ほかの wakalabo のアプリと同じリージョン
    region: process.env.CDK_DEFAULT_REGION ?? 'ap-southeast-2',
  },
  // 独自ドメインとその証明書 (us-east-1 の ACM)。cdk.json の context に書く。
  // 環境変数 WSHARE_DOMAIN / WSHARE_CERT_ARN でも上書きできる
  domainName: process.env.WSHARE_DOMAIN || app.node.tryGetContext('domainName') || undefined,
  certificateArn: process.env.WSHARE_CERT_ARN || app.node.tryGetContext('certificateArn') || undefined,
  // 1 ファイルの上限 (MB) と、1 つのスペースの容量 (GB)。cdk.json の context で変えられる
  maxUploadMb: num(app.node.tryGetContext('maxUploadMb'), 1024),
  quotaGb: num(app.node.tryGetContext('quotaGb'), 20),
});

// アプリごとの利用料を出すための目印。ダッシュボード (apps.wakalabo.net) が Cost Explorer でこのタグごとに集計する
cdk.Tags.of(stack).add('app', 'w-share');
