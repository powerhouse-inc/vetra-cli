/**
 * GitHub for a Studio on the developer's machine: the device flow of the
 * shared `vetra-studio` GitHub App (client id only, no client secret: the
 * one flow GitHub allows without it, refresh included), and the few API calls
 * that connect a project to a repository. The token goes to github.com and
 * api.github.com only.
 */

export const GITHUB_LOGIN = "https://github.com";
export const GITHUB_API = "https://api.github.com";

export interface GithubHttp {
  fetch?: typeof fetch;
  /** Each call's time limit (default 30 s): a hung call never holds the sign-in's lock. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const limitOf = (http?: GithubHttp) => AbortSignal.timeout(http?.timeoutMs ?? DEFAULT_TIMEOUT_MS);

export type DeviceCode = {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  intervalMs: number;
};

export type GithubTokens = {
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
  refreshExpiresAt: number;
};

export type TokenPoll =
  | { kind: "pending" }
  | { kind: "slow-down" }
  | { kind: "done"; tokens: GithubTokens }
  | { kind: "failed"; reason: "expired" | "denied" | "disabled" | "other"; message: string };

/** GitHub answered an API call with an error status. */
export class GithubApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "GithubApiError";
  }
}

/** GitHub refused the refresh token: the sign-in is over. */
export class GithubRefreshRefused extends Error {
  constructor() {
    super("GitHub refused the refresh token");
    this.name = "GithubRefreshRefused";
  }
}

const fetchOf = (http?: GithubHttp) => http?.fetch ?? fetch;

/** A POST to github.com's OAuth endpoints, answered as JSON (errors too, with status 200). */
async function oauthPost(path: string, body: Record<string, string>, http?: GithubHttp) {
  const res = await fetchOf(http)(`${GITHUB_LOGIN}${path}`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: limitOf(http),
  });
  const answer = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok && typeof answer.error !== "string") {
    throw new GithubApiError(res.status, `GitHub answered ${res.status}`);
  }
  return answer;
}

export async function requestDeviceCode(clientId: string, http?: GithubHttp, now = Date.now()): Promise<DeviceCode> {
  const answer = await oauthPost("/login/device/code", { client_id: clientId }, http);
  if (typeof answer.error === "string") {
    throw new GithubApiError(400, deviceErrorMessage(answer.error));
  }
  return {
    deviceCode: String(answer.device_code),
    userCode: String(answer.user_code),
    verificationUri: String(answer.verification_uri),
    expiresAt: now + Number(answer.expires_in) * 1000,
    intervalMs: Number(answer.interval ?? 5) * 1000,
  };
}

function deviceErrorMessage(error: string): string {
  return error === "device_flow_disabled"
    ? "The Vetra Studio GitHub app has the device flow turned off."
    : `GitHub refused the sign-in (${error}).`;
}

function tokensOf(answer: Record<string, unknown>, now: number): GithubTokens {
  return {
    accessToken: String(answer.access_token),
    accessExpiresAt: now + Number(answer.expires_in) * 1000,
    refreshToken: String(answer.refresh_token),
    refreshExpiresAt: now + Number(answer.refresh_token_expires_in) * 1000,
  };
}

export async function pollDeviceToken(
  clientId: string,
  deviceCode: string,
  http?: GithubHttp,
  now = Date.now(),
): Promise<TokenPoll> {
  const answer = await oauthPost(
    "/login/oauth/access_token",
    { client_id: clientId, device_code: deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code" },
    http,
  );
  switch (answer.error) {
    case undefined:
      return { kind: "done", tokens: tokensOf(answer, now) };
    case "authorization_pending":
      return { kind: "pending" };
    case "slow_down":
      return { kind: "slow-down" };
    case "expired_token":
      return { kind: "failed", reason: "expired", message: "The code expired before it was entered. Connect again." };
    case "access_denied":
      return { kind: "failed", reason: "denied", message: "GitHub sign-in was cancelled." };
    case "device_flow_disabled":
      return { kind: "failed", reason: "disabled", message: deviceErrorMessage("device_flow_disabled") };
    default:
      return { kind: "failed", reason: "other", message: deviceErrorMessage(String(answer.error)) };
  }
}

/** A new pair for `refreshToken`; device-flow tokens refresh without the client secret. */
export async function refreshTokens(
  clientId: string,
  refreshToken: string,
  http?: GithubHttp,
  now = Date.now(),
): Promise<GithubTokens> {
  const answer = await oauthPost(
    "/login/oauth/access_token",
    { client_id: clientId, grant_type: "refresh_token", refresh_token: refreshToken },
    http,
  );
  if (answer.error === "bad_refresh_token") throw new GithubRefreshRefused();
  if (typeof answer.error === "string") throw new GithubApiError(400, `GitHub refused the refresh (${answer.error}).`);
  return tokensOf(answer, now);
}

/** A call to api.github.com as the user. */
async function api(token: string, method: string, path: string, body: unknown, http?: GithubHttp) {
  return fetchOf(http)(`${GITHUB_API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: limitOf(http),
  });
}

async function apiJson<T>(token: string, method: string, path: string, body: unknown, http?: GithubHttp): Promise<T> {
  const res = await api(token, method, path, body, http);
  if (!res.ok) throw new GithubApiError(res.status, `GitHub answered ${res.status} to ${method} ${path}`);
  return (await res.json()) as T;
}

export type GithubUser = { id: number; login: string; name: string | null };

export async function getUser(token: string, http?: GithubHttp): Promise<GithubUser> {
  const user = await apiJson<{ id: number; login: string; name?: string | null }>(token, "GET", "/user", undefined, http);
  return { id: user.id, login: user.login, name: user.name ?? null };
}

export type GithubInstallation = { id: number; login: string; type: "User" | "Organization"; selected: boolean };

/** The accounts where the App is installed and the user can reach. */
export async function listInstallations(token: string, http?: GithubHttp): Promise<GithubInstallation[]> {
  const answer = await apiJson<{
    installations: { id: number; account: { login: string; type: string }; repository_selection: string }[];
  }>(token, "GET", "/user/installations?per_page=100", undefined, http);
  return answer.installations.map((i) => ({
    id: i.id,
    login: i.account.login,
    type: i.account.type === "Organization" ? "Organization" : "User",
    selected: i.repository_selection === "selected",
  }));
}

/** `canPush` is false when GitHub says the user may not push (a repository they only read). */
export type GithubRepo = { id: number; owner: string; name: string; url: string; canPush?: boolean };

const repoOf = (r: {
  id: number;
  name: string;
  owner: { login: string };
  html_url: string;
  permissions?: { push?: boolean };
}): GithubRepo => ({
  id: r.id,
  owner: r.owner.login,
  name: r.name,
  url: r.html_url,
  ...(typeof r.permissions?.push === "boolean" ? { canPush: r.permissions.push } : {}),
});

/** The repository name for a package: no scope, lower case, runs of anything else as `-`. */
export function repoSlug(packageName: string): string {
  const bare = packageName.replace(/^@[^/]+\//, "");
  const slug = bare
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "vetra-project";
}

const MAX_NAME_TRIES = 10;

/** A private repository named `baseName` (then `-2` … `-10`) in `account`, added to the
 * installation when it covers selected repositories only. */
export async function createPrivateRepository(
  token: string,
  account: GithubInstallation,
  baseName: string,
  http?: GithubHttp,
): Promise<GithubRepo> {
  const path = account.type === "Organization" ? `/orgs/${encodeURIComponent(account.login)}/repos` : "/user/repos";
  for (let attempt = 1; attempt <= MAX_NAME_TRIES; attempt++) {
    const name = attempt === 1 ? baseName : `${baseName}-${attempt}`;
    const res = await api(token, "POST", path, { name, private: true, auto_init: false }, http);
    if (res.status === 422 && (await nameTaken(res))) continue;
    if (!res.ok) throw new GithubApiError(res.status, `GitHub refused to create ${account.login}/${name} (${res.status}).`);
    const repo = repoOf((await res.json()) as Parameters<typeof repoOf>[0]);
    if (account.selected) {
      const added = await api(token, "PUT", `/user/installations/${account.id}/repositories/${repo.id}`, undefined, http);
      if (!added.ok) {
        throw new GithubApiError(added.status, `GitHub created ${repo.owner}/${repo.name} but did not add it to the app.`);
      }
    }
    return repo;
  }
  throw new GithubApiError(422, `Every name from ${baseName} to ${baseName}-${MAX_NAME_TRIES} is taken in ${account.login}.`);
}

async function nameTaken(res: Response): Promise<boolean> {
  const body = (await res.json().catch(() => ({}))) as { errors?: { field?: string; message?: string }[] };
  // Only a name in use: an invalid name stays invalid whatever its suffix.
  return (body.errors ?? []).some((e) => /already exists/i.test(e.message ?? ""));
}

/** The repository when the user's token reaches it; undefined on 404. */
export async function getRepository(
  token: string,
  owner: string,
  name: string,
  http?: GithubHttp,
): Promise<GithubRepo | undefined> {
  const res = await api(token, "GET", `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, undefined, http);
  if (res.status === 404) return undefined;
  if (!res.ok) throw new GithubApiError(res.status, `GitHub answered ${res.status} for ${owner}/${name}.`);
  return repoOf((await res.json()) as Parameters<typeof repoOf>[0]);
}
