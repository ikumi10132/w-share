import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cdk from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { DynamoEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import { securityHeadersPolicy } from './csp.js';

// API Gateway のアクセスログの形 (1 リクエスト 1 行の JSON)。wakalabo-apps の ACCESS_LOG_FORMAT と同じにする。
// URL のパスやクエリ (共有リンクのトークンやファイルの ID が入る) と本文は残さず、ルートの名前 (routeKey) だけを残す
const ACCESS_LOG_FORMAT = JSON.stringify({
  t: '$context.requestTimeEpoch',
  id: '$context.requestId',
  route: '$context.routeKey',
  status: '$context.status',
  latency: '$context.responseLatency',
  ilatency: '$context.integrationLatency',
  sub: '$context.authorizer.claims.sub',
  ip: '$context.identity.sourceIp',
  ua: '$context.identity.userAgent',
  err: '$context.error.message',
  ierr: '$context.integrationErrorMessage',
})
  .replace('"$context.status"', '$context.status')
  .replace('"$context.responseLatency"', '$context.responseLatency');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LOCAL_DEV_URL = 'http://localhost:5173';
/**
 * ローカル開発 (npm run dev) の画面からの呼び出し。本番では許可せず、
 * `npx cdk deploy -c localDev=true` でデプロイしたときだけ許可する
 */
const devOrigins = (scope: Construct): string[] =>
  [true, 'true'].includes(scope.node.tryGetContext('localDev')) ? [LOCAL_DEV_URL] : [];

export interface WShareStackProps extends cdk.StackProps {
  /**
   * 独自ドメイン (例 w-share.wakalabo.net)。certificateArn とセットで指定する。
   * 証明書は CloudFront の決まりで us-east-1 に置く必要があり、CloudShell で AWS CLI から作成する (README 参照)
   */
  domainName?: string;
  certificateArn?: string;
  /** 1 ファイルの大きさの上限 (MB) */
  maxUploadMb: number;
  /** 1 つのスペースで使える容量 (GB。ごみ箱の分も含む) */
  quotaGb: number;
}

export class WShareStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: WShareStackProps) {
    super(scope, id, props);

    if (!!props.domainName !== !!props.certificateArn) {
      throw new Error('WSHARE_DOMAIN と WSHARE_CERT_ARN は両方指定してください');
    }
    if (props.certificateArn && !props.certificateArn.startsWith('arn:aws:acm:us-east-1:')) {
      throw new Error('CloudFront で使う証明書は us-east-1 で作成したものを指定してください');
    }

    // ---------- データ (DynamoDB): フォルダ・ファイルの情報、共有の相手、共有リンク ----------
    // オンデマンド課金。項目が消えたら (ごみ箱の期限・完全に削除) Streams で S3 の中身も消す
    const table = new dynamodb.TableV2(this, 'Table', {
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      timeToLiveAttribute: 'ttl',
      dynamoStream: dynamodb.StreamViewType.OLD_IMAGE,
      globalSecondaryIndexes: [
        // フォルダの中身 (PARENT#<親>)、共有フォルダの一覧 (SPACES)、ファイルの共有リンク (LINKS#<ファイル>)
        {
          indexName: 'gsi1',
          partitionKey: { name: 'gsi1pk', type: dynamodb.AttributeType.STRING },
          sortKey: { name: 'gsi1sk', type: dynamodb.AttributeType.STRING },
        },
        // スペースのすべて (SPACE#<id>)。検索・容量・ごみ箱
        {
          indexName: 'gsi2',
          partitionKey: { name: 'gsi2pk', type: dynamodb.AttributeType.STRING },
          sortKey: { name: 'gsi2sk', type: dynamodb.AttributeType.STRING },
        },
      ],
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN, // スタックを消してもデータは残す
    });

    // ---------- 画面 (S3 + CloudFront) ----------
    const siteBucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    const customDomain =
      props.domainName && props.certificateArn ? { name: props.domainName, certificateArn: props.certificateArn } : undefined;

    // 応答ヘッダー: CSP (動かしてよいスクリプト・通信してよい相手) と安全のためのヘッダー (infra/lib/csp.ts)。
    // ファイルは S3 と直接やりとりするので、このリージョンの S3 を許可する
    // (バケット名を書くと CloudFront → ヘッダー → バケット → CORS → CloudFront と循環するため)
    const securityHeaders = securityHeadersPolicy(this, 'SecurityHeaders', {
      distDir: path.join(root, 'web/dist'),
      region: this.region,
      files: [`https://*.s3.${this.region}.amazonaws.com`],
    });

    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: securityHeaders,
      },
      defaultRootObject: 'index.html',
      // 共有リンク (/s/<トークン>) なども index.html で開く
      errorResponses: [403, 404].map((httpStatus) => ({ httpStatus, responseHttpStatus: 200, responsePagePath: '/index.html' })),
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200, // 日本を含む
      ...(customDomain && {
        domainNames: [customDomain.name],
        certificate: acm.Certificate.fromCertificateArn(this, 'Certificate', customDomain.certificateArn),
      }),
    });
    const cloudfrontUrl = `https://${distribution.distributionDomainName}`;
    const siteUrls = customDomain ? [`https://${customDomain.name}`, cloudfrontUrl] : [cloudfrontUrl];
    const siteUrl = siteUrls[0]!;

    // ---------- ファイルの置き場所 (S3) ----------
    // バージョニング: 上書きしても前の版が残る (版の履歴)。前の版は 90 日で消える
    const filesBucket = new s3.Bucket(this, 'FilesBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      versioned: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN, // スタックを消してもファイルは残す
      lifecycleRules: [
        {
          id: 'old-versions',
          noncurrentVersionExpiration: cdk.Duration.days(90),
          expiredObjectDeleteMarker: true,
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
        },
      ],
      // 画面から直接アップロード (POST) し、文字のファイルのプレビューを読む (GET)
      cors: [
        {
          allowedOrigins: [...siteUrls, ...devOrigins(this)],
          allowedMethods: [s3.HttpMethods.POST, s3.HttpMethods.GET],
          allowedHeaders: ['*'],
          maxAge: 3600,
        },
      ],
    });

    // ---------- ログイン: W-SSO (wakalabo-apps が SSM に置いた値を読む) ----------
    const wssoPoolId = ssm.StringParameter.valueForStringParameter(this, '/wakalabo/auth/user-pool-id');
    const wssoClientId = ssm.StringParameter.valueForStringParameter(this, '/wakalabo/auth/wsso-client-id');
    const ssoUrl = ssm.StringParameter.valueForStringParameter(this, '/wakalabo/auth/sso-url');

    // ---------- API (API Gateway + Lambda) ----------
    const fnDefaults = {
      projectRoot: root,
      depsLockFilePath: path.join(root, 'package-lock.json'),
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      bundling: { minify: true, sourceMap: true, externalModules: [] },
    };
    const fn = new nodejs.NodejsFunction(this, 'ApiFunction', {
      ...fnDefaults,
      entry: path.join(root, 'api/src/handler.ts'),
      memorySize: 256,
      timeout: cdk.Duration.seconds(15),
      environment: {
        TABLE_NAME: table.tableName,
        BUCKET_NAME: filesBucket.bucketName,
        USER_POOL_ID: wssoPoolId,
        MAX_UPLOAD_MB: String(props.maxUploadMb),
        QUOTA_GB: String(props.quotaGb),
        NODE_OPTIONS: '--enable-source-maps',
      },
      logGroup: new logs.LogGroup(this, 'ApiLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.DESTROY }),
    });
    table.grantReadWriteData(fn);
    // 署名付き URL (アップロード・ダウンロード) を作り、版の一覧を読み、前の版に戻す
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:PutObject', 's3:GetObject', 's3:GetObjectVersion'],
        resources: [filesBucket.arnForObjects('files/*')],
      }),
    );
    fn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:ListBucket', 's3:ListBucketVersions'], resources: [filesBucket.bucketArn] }));
    // 共有の相手を選ぶため、W-share を使える人 (app-w-share と admin のグループ) の一覧を読む
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['cognito-idp:ListUsersInGroup'],
        resources: [`arn:aws:cognito-idp:${this.region}:${this.account}:userpool/${wssoPoolId}`],
      }),
    );

    // ---------- 後片付け (DynamoDB Streams → Lambda) ----------
    // ごみ箱の 30 日が過ぎた・完全に削除した・途中で止まったアップロード → S3 の中身 (すべての版) を消す
    const cleanupFn = new nodejs.NodejsFunction(this, 'CleanupFunction', {
      ...fnDefaults,
      entry: path.join(root, 'api/src/cleanup.ts'),
      memorySize: 256,
      timeout: cdk.Duration.minutes(1),
      environment: { TABLE_NAME: table.tableName, BUCKET_NAME: filesBucket.bucketName, NODE_OPTIONS: '--enable-source-maps' },
      logGroup: new logs.LogGroup(this, 'CleanupLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.DESTROY }),
    });
    table.grantReadWriteData(cleanupFn);
    cleanupFn.addToRolePolicy(
      new iam.PolicyStatement({ actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'], resources: [filesBucket.arnForObjects('files/*')] }),
    );
    cleanupFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:ListBucketVersions'], resources: [filesBucket.bucketArn] }));
    cleanupFn.addEventSource(
      new DynamoEventSource(table, {
        startingPosition: lambda.StartingPosition.TRIM_HORIZON,
        batchSize: 50,
        retryAttempts: 5,
        bisectBatchOnError: true,
        // 消えたときだけ動かす (追加・変更では動かさない)
        filters: [lambda.FilterCriteria.filter({ eventName: lambda.FilterRule.isEqual('REMOVE') })],
      }),
    );

    const authorizer = new HttpJwtAuthorizer('WssoAuthorizer', `https://cognito-idp.${this.region}.amazonaws.com/${wssoPoolId}`, {
      jwtAudience: [wssoClientId],
    });
    const api = new apigw.HttpApi(this, 'HttpApi', {
      defaultAuthorizer: authorizer,
      corsPreflight: {
        allowOrigins: [...siteUrls, ...devOrigins(this)],
        allowMethods: [apigw.CorsHttpMethod.GET, apigw.CorsHttpMethod.POST, apigw.CorsHttpMethod.PUT, apigw.CorsHttpMethod.DELETE],
        allowHeaders: ['authorization', 'content-type'],
        maxAge: cdk.Duration.hours(1),
      },
    });
    const integration = new HttpLambdaIntegration('ApiIntegration', fn);
    const { GET, POST, PUT, DELETE } = apigw.HttpMethod;
    const routes: [string, apigw.HttpMethod[]][] = [
      ['/me', [GET]],
      ['/users', [GET]],
      ['/spaces', [GET, POST]],
      ['/spaces/{id}', [PUT, DELETE]],
      ['/spaces/{id}/usage', [GET]],
      ['/spaces/{id}/trash', [GET, DELETE]],
      ['/folders', [POST]],
      ['/folders/{id}', [GET]],
      ['/uploads', [POST]],
      ['/uploads/{id}/complete', [POST]],
      ['/nodes/{id}', [GET, PUT, DELETE]],
      ['/nodes/{id}/restore', [POST]],
      ['/nodes/{id}/trash', [DELETE]],
      ['/files/{id}/url', [GET]],
      ['/files/{id}/versions', [GET]],
      ['/files/{id}/versions/{versionId}/restore', [POST]],
      ['/files/{id}/links', [GET, POST]],
      ['/files/{id}/links/{linkId}', [DELETE]],
      ['/search', [GET]],
    ];
    for (const [p, methods] of routes) api.addRoutes({ path: p, methods, integration });
    // 共有リンクを開いた人 (ログインなし)。トークンは Lambda で確かめる
    const publicRoutes = api.addRoutes({ path: '/public/{token}', methods: [GET], integration, authorizer: new apigw.HttpNoneAuthorizer() });

    const stage = api.defaultStage?.node.defaultChild as apigw.CfnStage;
    stage.defaultRouteSettings = { throttlingBurstLimit: 20, throttlingRateLimit: 10 };
    // 共有リンクは誰でも呼べるので、回数を絞る (トークンの総当たりを防ぐ)
    // (routeSettings は CDK が名前を変換しないので、CloudFormation の書き方 (先頭が大文字) で書く)
    stage.routeSettings = { 'GET /public/{token}': { ThrottlingBurstLimit: 5, ThrottlingRateLimit: 2 } };
    // ルートができてから設定する (ないルートの設定はエラーになる)
    for (const r of publicRoutes) stage.node.addDependency(r);
    // 操作のログ (誰が・どの操作を・結果・応答時間)。apps.wakalabo.net の「ログ」で見る (90 日で消える)
    const accessLogs = new logs.LogGroup(this, 'AccessLogs', {
      logGroupName: '/wakalabo/access/w-share',
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    stage.accessLogSettings = { destinationArn: accessLogs.logGroupArn, format: ACCESS_LOG_FORMAT };

    // ---------- 画面のデプロイ ----------
    new s3deploy.BucketDeployment(this, 'DeployWeb', {
      sources: [
        s3deploy.Source.asset(path.join(root, 'web/dist')),
        s3deploy.Source.jsonData('config.json', {
          // 画面のログ (開いた画面・画面のエラー) の送り先。wakalabo-apps が SSM に置く
          logUrl: ssm.StringParameter.valueForStringParameter(this, '/wakalabo/log/events-url'),
          apiUrl: api.apiEndpoint,
          ssoUrl,
          wssoClientId,
          region: this.region,
        }),
      ],
      destinationBucket: siteBucket,
      distribution,
      distributionPaths: ['/*'],
    });

    new cdk.CfnOutput(this, 'SiteUrl', { value: siteUrl });
    new cdk.CfnOutput(this, 'CloudFrontDomain', { value: distribution.distributionDomainName });
    new cdk.CfnOutput(this, 'ApiUrl', { value: api.apiEndpoint });
    new cdk.CfnOutput(this, 'TableName', { value: table.tableName });
    new cdk.CfnOutput(this, 'FilesBucketName', { value: filesBucket.bucketName });

    new ssm.StringParameter(this, 'SiteUrlParam', { parameterName: '/wakalabo/w-share/site-url', stringValue: siteUrl });
  }
}
