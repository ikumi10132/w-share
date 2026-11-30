# W-share

wakalabo のファイル共有アプリです。SharePoint のように、フォルダごとに共有する相手を決めてファイルを置けます。

| 機能 | 内容 |
|---|---|
| **マイファイル** | 自分だけが見られる場所 (管理者でも見られません) |
| **共有フォルダ** | いちばん上のフォルダごとに、共有する相手と役割を決める。オーナー (共有の相手を変えられる) / 編集できる (追加・変更・削除) / 見るだけ (表示・ダウンロード) |
| **アップロード** | ボタンかドラッグ & ドロップで、何個でも同時に。1 ファイル 1 GB まで。進み具合の表示と取り消し |
| **プレビュー** | 画像・動画・音声・PDF・テキストをブラウザで表示。←→ で前後のファイルへ |
| **版の履歴** | 同じ名前で上書きすると前の版が残り、いつでもダウンロード・元に戻せる (前の版は 90 日で消える) |
| **ごみ箱** | 消したファイル・フォルダは 30 日間ごみ箱に残り、元に戻せる。30 日たつと自動で完全に削除 |
| **共有リンク** | ログインしていない人にも、期限付き (1・7・30 日) のダウンロード用リンクを渡せる。いつでも止められる |
| **検索** | 見られるすべての場所から、ファイル名・フォルダ名で |
| **移動・名前の変更** | 別の共有フォルダやマイファイルへも移動できる |

```
[スマホ/PC] ─▶ CloudFront + S3 (React の画面)                https://w-share.wakalabo.net
     │
     ├─▶ API Gateway (W-SSO でログイン必須) ─▶ Lambda ─┬─▶ DynamoDB (フォルダ・ファイルの情報、共有の相手、共有リンク)
     │                                                └─▶ S3 の署名付き URL を発行
     ├─▶ S3 (ファイル置き場) に直接アップロード・ダウンロード (署名付き URL。Lambda は中身を通さない)
     └─▶ API Gateway /public/{token} (共有リンク。ログインなし)

DynamoDB から項目が消えたとき (ごみ箱の 30 日・完全に削除) ─▶ DynamoDB Streams ─▶ Lambda (後片付け) ─▶ S3 の中身を消す
```

| ディレクトリ | 内容 |
|---|---|
| `api/` | Lambda (TypeScript)。`handler.ts` が API、`cleanup.ts` が後片付け、`logic.ts` が権限・名前の判定 (画面からも使う) |
| `web/` | 画面 (React + Vite) |
| `infra/` | AWS CDK。S3 (画面・ファイル) / CloudFront / API Gateway / Lambda / DynamoDB |

## はじめて使うまで (1 回だけ)

W-SSO (共通ログイン) は、登録した URL にしかログイン後に戻りません。wakalabo-apps には `https://w-share.wakalabo.net` で登録するので、
W-share は独自ドメイン `w-share.wakalabo.net` で開くようにします (kakeibo・MyTask! と同じ)。

### 1. 証明書を作る (CloudShell)

CloudFront で使う証明書は、AWS の決まりで **us-east-1** に作ります。

1. 証明書を申請し、確認用の CNAME を表示する
   ```bash
   ARN=$(aws acm request-certificate --region us-east-1 --domain-name w-share.wakalabo.net --validation-method DNS --query CertificateArn --output text) && echo "ARN=$ARN" && sleep 10 && aws acm describe-certificate --region us-east-1 --certificate-arn "$ARN" --query 'Certificate.DomainValidationOptions[0].ResourceRecord' --output table
   ```
2. 表示された CNAME (Name / Value) をお名前.com に登録し、状態が `ISSUED` になるまで待つ (数分〜30 分ほど)
   ```bash
   aws acm list-certificates --region us-east-1 --query 'CertificateSummaryList[].[DomainName,Status,CertificateArn]' --output table
   ```
3. `infra/cdk.json` の context に `"domainName": "w-share.wakalabo.net"` と `"certificateArn": "<表示された ARN>"` を書いて push する
   (ARN は秘密情報ではありません。Claude に ARN を伝えれば書き込みます)

### 2. W-share をデプロイする (CloudShell)

このアカウント (新しい AWS エクスペリエンス) は、AWS が管理する制限 (SCP) で GitHub との OIDC 連携が禁止されているため、
GitHub Actions からはデプロイできません。AWS コンソールの **CloudShell** からデプロイします。

1. AWS コンソール右上の `>_` アイコンで CloudShell を開く (リージョンは ap-southeast-2)
2. 次をまとめて貼り付けて Enter

```bash
curl -so- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash >/dev/null && source ~/.nvm/nvm.sh && nvm install 22 >/dev/null \
  && cd /tmp && rm -rf w-share && git clone --depth 1 https://github.com/ikumi10132/w-share.git && cd w-share \
  && npm ci && npm run build && cd infra && npx cdk deploy WShare --require-approval never
```

- 最後に `WShare.CloudFrontDomain` が表示されます。お名前.com で `w-share` の CNAME をこの値に向けてください
- コードを更新したときも、同じコマンドを貼り付けるだけです

### 3. wakalabo-apps をデプロイする

wakalabo-apps の `shared/apps.ts` に W-share を登録してあります。wakalabo-apps をデプロイすると、
グループ `app-w-share` が作られ、W-SSO のログイン画面から W-share に戻れるようになります (wakalabo-apps の README のコマンド)。

### 4. 使う人をグループに入れる

ダッシュボード (apps.wakalabo.net) の「ユーザー管理」で、使う人を `app-w-share` に入れます (admin は最初から使えます)。
共有フォルダの「共有の相手」に選べるのは、W-share を使える人だけです。

## 権限のしくみ

- W-share を使えるか: Cognito のグループ `app-w-share` か `admin` (W-SSO のトークンで API Gateway と Lambda が確かめる)
- どのファイルを見られるか: いちばん上のフォルダ (スペース) ごとの共有の相手と役割。中のフォルダ・ファイルはそれに従う
- 管理者 (`admin`) は、共有の相手でなくても、すべての共有フォルダをオーナーとして扱える。**マイファイルは本人だけ**
- 共有リンクは「編集できる」以上の人が作れる。リンクを知っている人は誰でもダウンロードできるので、期限を短めに

## データとバックアップ

- ファイルの S3 バケットと DynamoDB のテーブルは、スタックを消しても残ります (DynamoDB は削除保護あり)
- DynamoDB はポイントインタイムリカバリ (過去 35 日の任意の時点に戻せる) を有効にしています
- S3 はバージョニングを有効にしていて、上書きした前の版は 90 日残ります
- ごみ箱から完全に削除したファイル (30 日たったものを含む) は、S3 のすべての版も消えるので元に戻せません

## ローカル開発

デプロイ後の出力値で `web/public/config.json` を作ります (`config.example.json` を参照)。

```bash
npm run dev   # http://localhost:5173
npm test      # API のテスト (DynamoDB・S3・Cognito はメモリ上の簡易版に差し替え)
```

localhost:5173 からの API とファイル置き場の呼び出しは本番では許可していません。開発するときだけ `cdk deploy` に `-c localDev=true` を付けてデプロイしてください (終わったら付けずにデプロイし直す)。

## 費用の目安

数人で使うなら、ほとんどはファイルの保存量の分だけです。

- S3 (ap-southeast-2 の標準): 1 GB あたり月 約 0.025 USD (10 GB で月 約 0.25 USD)。前の版・ごみ箱の分も含む
- ダウンロード (インターネットへの転送): 月 100 GB まで無料 (AWS 全体の無料枠)。超えると 1 GB あたり約 0.11 USD
- Lambda / API Gateway / DynamoDB / CloudFront: 個人利用の量ならほぼ 0 円
- CloudWatch Logs は 1 か月 (操作のログは 90 日) で自動削除
- 使いすぎを防ぐため、1 ファイル 1 GB・1 つのスペース 20 GB までにしています。変えるときは `infra/cdk.json` の context に `"maxUploadMb": 2048` や `"quotaGb": 50` を書いてデプロイします
- 常時稼働のサーバー・定期実行・NAT・固定 IP は使っていません

このアプリの AWS リソースには `app=w-share` のタグを付けてあり、ダッシュボードでアプリ別の利用料として集計されます。
