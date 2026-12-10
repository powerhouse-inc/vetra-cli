/**
 * The GitHub sign-in of this computer, beside ph's identities:
 * `<dirname(identityHome())>/github/<client id>.json`, mode 0600. One per
 * computer, for every project. Refresh tokens rotate on every use, so a
 * refresh runs under a cross-process lock and re-reads the file first:
 * another Studio, or a terminal command, may have refreshed already.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { identityHome } from "@powerhousedao/shared/clis/identity";
import { lock } from "proper-lockfile";
import { GithubRefreshRefused, refreshTokens, type GithubHttp, type GithubTokens } from "./client.js";

export type StoredGithubLogin = GithubTokens & { login: string; id: number; name: string | null };

/** Refresh when less than this is left. */
const REFRESH_MARGIN_MS = 5 * 60_000;

export function githubTokenFile(clientId: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(path.dirname(identityHome(env)), "github", `${clientId}.json`);
}

export function readGithubLogin(clientId: string, env?: NodeJS.ProcessEnv): StoredGithubLogin | undefined {
  try {
    const stored = JSON.parse(readFileSync(githubTokenFile(clientId, env), "utf8")) as StoredGithubLogin;
    return typeof stored.accessToken === "string" && typeof stored.refreshToken === "string" ? stored : undefined;
  } catch {
    return undefined;
  }
}

export function writeGithubLogin(clientId: string, login: StoredGithubLogin, env?: NodeJS.ProcessEnv): void {
  const file = githubTokenFile(clientId, env);
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  // Written aside and renamed: a reader never sees half a file.
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(login)}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
}

export function deleteGithubLogin(clientId: string, env?: NodeJS.ProcessEnv): void {
  rmSync(githubTokenFile(clientId, env), { force: true });
}

/** The sign-in with an access token good for at least 5 more minutes; undefined when there is
 * none, or when GitHub refuses the refresh (the sign-in is then forgotten). */
export async function githubAccessToken(
  clientId: string,
  deps: {
    http?: GithubHttp;
    env?: NodeJS.ProcessEnv;
    now?: () => number;
    /** How often a held lock is refreshed (tests shorten it). */
    lock?: { update?: number };
  } = {},
): Promise<StoredGithubLogin | undefined> {
  const now = deps.now ?? Date.now;
  const held = readGithubLogin(clientId, deps.env);
  if (!held) return undefined;
  if (held.accessExpiresAt - now() > REFRESH_MARGIN_MS) return held;
  const file = githubTokenFile(clientId, deps.env);
  if (!existsSync(file)) return undefined;
  const release = await lock(file, {
    realpath: false,
    stale: 30_000,
    ...(deps.lock?.update ? { update: deps.lock.update } : {}),
    retries: { retries: 40, factor: 1.2, minTimeout: 50, maxTimeout: 500 },
    // The default throws from the lock's refresh timer and would crash the daemon (a laptop that
    // slept, a lock removed by hand). The file is re-read under the lock, so carry on.
    onCompromised: () => undefined,
  });
  try {
    const current = readGithubLogin(clientId, deps.env);
    if (!current) return undefined;
    if (current.accessExpiresAt - now() > REFRESH_MARGIN_MS) return current;
    let tokens: GithubTokens;
    try {
      tokens = await refreshTokens(clientId, current.refreshToken, deps.http, now());
    } catch (error) {
      if (error instanceof GithubRefreshRefused) {
        deleteGithubLogin(clientId, deps.env);
        return undefined;
      }
      throw error;
    }
    const next = { ...current, ...tokens };
    writeGithubLogin(clientId, next, deps.env);
    return next;
  } finally {
    await release().catch(() => undefined);
  }
}
