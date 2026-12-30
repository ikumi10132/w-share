// W-share を使える人 (Cognito の app-w-share グループと管理者) の一覧。共有の相手を選ぶときと、名前の表示に使う
import { CognitoIdentityProviderClient, ListUsersInGroupCommand } from '@aws-sdk/client-cognito-identity-provider';
import { ADMIN_GROUP, APP_GROUP } from './logic.js';
import type { UserInfo } from './types.js';

export interface Directory {
  list(): Promise<UserInfo[]>;
}

const CACHE_MS = 5 * 60_000;

export function cognitoDirectory(poolId = process.env.USER_POOL_ID ?? ''): Directory {
  const cognito = new CognitoIdentityProviderClient({});
  let cache: { at: number; users: UserInfo[] } | undefined;

  async function group(name: string): Promise<UserInfo[]> {
    const out: UserInfo[] = [];
    let NextToken: string | undefined;
    do {
      const r = await cognito.send(new ListUsersInGroupCommand({ UserPoolId: poolId, GroupName: name, NextToken, Limit: 60 }));
      for (const u of r.Users ?? []) {
        if (u.Enabled === false) continue;
        const attr = (n: string) => u.Attributes?.find((a) => a.Name === n)?.Value;
        const sub = attr('sub');
        const display = attr('name');
        if (sub) out.push({ sub, email: attr('email') ?? u.Username ?? sub, ...(display ? { name: display } : {}) });
      }
      NextToken = r.NextToken;
    } while (NextToken);
    return out;
  }

  return {
    async list() {
      if (cache && Date.now() - cache.at < CACHE_MS) return cache.users;
      const all = [...(await group(APP_GROUP)), ...(await group(ADMIN_GROUP))];
      const users = [...new Map(all.map((u) => [u.sub, u])).values()].sort((a, b) => a.email.localeCompare(b.email));
      cache = { at: Date.now(), users };
      return users;
    },
  };
}
