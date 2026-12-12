/**
 * Settings → GitHub in a Studio on the developer's machine, for one Studio
 * run: the device-flow sign-in (polled in the background), the accounts
 * where the `vetra-studio` App is installed, the project's repository
 * (created private, or the project's own GitHub `origin` adopted), and Push.
 * GitHub is the only server it talks to. A hosted Studio connects through
 * Vetra Cloud instead, and gets `unavailable` here.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { MAIN_BRANCH, workspaceGit } from "../launch/git-versions.js";
import { tokenEnv } from "../launch/mirror.js";
import {
  createPrivateRepository,
  getRepository,
  getUser,
  GithubApiError,
  listInstallations,
  pollDeviceToken,
  repoSlug,
  requestDeviceCode,
  type DeviceCode,
  type GithubHttp,
  type GithubInstallation,
} from "./client.js";
import type { RepositoryProof } from "../labs/app-identity.js";
import { readPackageRepository, writePackageRepository } from "./package-json.js";
import { readProjectRepository, writeProjectRepository, type ProjectRepository } from "./project-record.js";
import {
  gitReady,
  githubHttpsUrl,
  githubOrigin,
  prepareLocalRepository,
  PUSH_COPY,
  pushProject,
  readOrigin,
  type PushResult,
} from "./push.js";
import {
  forgetGithubLogin,
  githubAccessToken,
  readGithubLogin,
  writeGithubLogin,
  type StoredGithubLogin,
} from "./token-store.js";

export type GithubLocalState =
  | { kind: "unavailable"; reason: "hosted" | "no-client-id" }
  | { kind: "not-connected"; error?: string }
  | { kind: "waiting"; userCode: string; verificationUri: string; expiresAt: string }
  | {
      kind: "connected";
      login: string;
      suggestedName: string;
      /** Where to install the app on another account. */
      installUrl: string;
      repository?: ProjectRepository;
      origin?: { owner: string; name: string };
      /** No origin, and package.json names this repository: offered for Use, next to Create. */
      declared?: { owner: string; name: string };
      /** The project has an `origin` that is not an HTTPS github.com address: Studio leaves it. */
      otherOrigin?: true;
      lastPush?: { at: string; sha: string };
    };

/** A refusal said in plain words; the preview server answers it 409. */
export class GithubLocalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GithubLocalError";
  }
}

export const LOCAL_GITHUB_COPY = {
  signInFirst: "Connect GitHub first.",
  repositoryFirst: "Connect a repository first.",
  noAnswer: "GitHub didn't answer. Connect again.",
  retry: "GitHub didn't answer. Try again.",
  hasOrigin: "This project already has an origin; use it instead.",
  noOrigin: "This project has no GitHub origin to use.",
  notGithubOrigin: "This project's origin isn't on github.com; Studio leaves it as it is.",
  cannotPush: (owner: string, name: string) => `Your GitHub account can't push to ${owner}/${name}.`,
  notInstalled: (owner: string) => `The Vetra Studio app isn't installed on ${owner}. Install it there, then try again.`,
  unreachable: (owner: string, name: string) =>
    `The Vetra Studio app can't reach ${owner}/${name}. Install it on that account, then try again.`,
} as const;

export interface LocalGithubDeps {
  workdir: string;
  cloud: boolean;
  clientId?: string;
  appSlug: string;
  http?: GithubHttp;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** Waits between device-flow polls (tests make it instant). */
  pollDelay?: (ms: number) => Promise<void>;
  /** Writes the repository's address into the package document. */
  recordPackageUrl?: (url: string) => Promise<void>;
  push?: typeof pushProject;
  /** Where Use fetches GitHub's history from (tests point it at a local repository). */
  fetchUrlFor?: (repo: { owner: string; name: string }) => string;
}

type Flow = { code: DeviceCode; cancelled: boolean };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const SLOW_DOWN_MS = 5000;

export class LocalGithub {
  private flow?: Flow;
  private lastError?: string;
  private lastPush?: { at: string; sha: string };

  constructor(private readonly deps: LocalGithubDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private unavailable(): GithubLocalState | undefined {
    if (this.deps.cloud) return { kind: "unavailable", reason: "hosted" };
    if (!this.deps.clientId) return { kind: "unavailable", reason: "no-client-id" };
    return undefined;
  }

  private clientId(): string {
    const id = this.deps.clientId;
    if (this.deps.cloud || !id) throw new GithubLocalError("GitHub isn't available in this Studio.");
    return id;
  }

  private suggestedName(): string {
    try {
      const pkg = JSON.parse(readFileSync(path.join(this.deps.workdir, "package.json"), "utf8")) as { name?: unknown };
      if (typeof pkg.name === "string" && pkg.name.trim()) return repoSlug(pkg.name);
    } catch {
      // No package.json: the folder's name.
    }
    return repoSlug(path.basename(this.deps.workdir));
  }

  async state(): Promise<GithubLocalState> {
    const unavailable = this.unavailable();
    if (unavailable) return unavailable;
    if (this.flow) {
      return {
        kind: "waiting",
        userCode: this.flow.code.userCode,
        verificationUri: this.flow.code.verificationUri,
        expiresAt: new Date(this.flow.code.expiresAt).toISOString(),
      };
    }
    const login = readGithubLogin(this.clientId(), this.deps.env);
    if (!login || login.refreshExpiresAt <= this.now()) {
      return { kind: "not-connected", ...(this.lastError ? { error: this.lastError } : {}) };
    }
    const { remote, origin, repository, declared } = await this.linked();
    return {
      kind: "connected",
      login: login.login,
      suggestedName: this.suggestedName(),
      installUrl: this.installUrl(),
      ...(repository ? { repository } : {}),
      ...(origin ? { origin } : {}),
      // No origin: the repository package.json names is offered for Use, next to Create.
      ...(!remote && declared ? { declared } : {}),
      ...(remote && !origin ? { otherOrigin: true as const } : {}),
      ...(this.lastPush ? { lastPush: this.lastPush } : {}),
    };
  }

  /** Starts the device flow (one at a time); the state then shows the code to enter. */
  async connect(): Promise<GithubLocalState> {
    const unavailable = this.unavailable();
    if (unavailable) return unavailable;
    const current = await this.state();
    if (current.kind !== "not-connected") return current;
    this.lastError = undefined;
    let code: DeviceCode;
    try {
      code = await requestDeviceCode(this.clientId(), this.deps.http, this.now());
    } catch (error) {
      throw new GithubLocalError(error instanceof GithubApiError ? error.message : LOCAL_GITHUB_COPY.noAnswer);
    }
    const flow: Flow = { code, cancelled: false };
    this.flow = flow;
    void this.poll(flow);
    return this.state();
  }

  private async poll(flow: Flow): Promise<void> {
    const clientId = this.clientId();
    const delay = this.deps.pollDelay ?? sleep;
    let interval = flow.code.intervalMs;
    // Read through a call: a cancel lands while a poll is awaited.
    const cancelled = () => flow.cancelled;
    const end = (error?: string) => {
      if (this.flow === flow) this.flow = undefined;
      this.lastError = error;
    };
    try {
      for (;;) {
        await delay(interval);
        if (cancelled()) return;
        if (this.now() > flow.code.expiresAt) return end("The code expired before it was entered. Connect again.");
        const answer = await pollDeviceToken(clientId, flow.code.deviceCode, this.deps.http, this.now());
        if (cancelled()) return;
        if (answer.kind === "pending") continue;
        if (answer.kind === "slow-down") {
          interval += SLOW_DOWN_MS;
          continue;
        }
        if (answer.kind === "failed") return end(answer.message);
        const user = await getUser(answer.tokens.accessToken, this.deps.http);
        // A Cancel while GitHub said who signed in keeps nothing.
        if (cancelled()) return;
        writeGithubLogin(clientId, { ...answer.tokens, login: user.login, id: user.id, name: user.name }, this.deps.env);
        return end();
      }
    } catch {
      if (!cancelled()) end(LOCAL_GITHUB_COPY.noAnswer);
    }
  }

  async cancel(): Promise<GithubLocalState> {
    if (this.flow) this.flow.cancelled = true;
    this.flow = undefined;
    return this.state();
  }

  /** Signs GitHub out of Studio on this computer (every project); the project's record stays. */
  async disconnect(): Promise<GithubLocalState> {
    const unavailable = this.unavailable();
    if (unavailable) return unavailable;
    if (this.flow) this.flow.cancelled = true;
    this.flow = undefined;
    this.lastError = undefined;
    this.lastPush = undefined;
    await forgetGithubLogin(this.clientId(), this.deps.env);
    return this.state();
  }

  private async signedIn(): Promise<StoredGithubLogin> {
    let login: StoredGithubLogin | undefined;
    try {
      login = await githubAccessToken(this.clientId(), { http: this.deps.http, env: this.deps.env, now: this.deps.now });
    } catch (error) {
      if (error instanceof GithubLocalError) throw error;
      throw new GithubLocalError(error instanceof GithubApiError ? error.message : LOCAL_GITHUB_COPY.retry);
    }
    if (!login) throw new GithubLocalError(LOCAL_GITHUB_COPY.signInFirst);
    return login;
  }

  private installUrl(): string {
    return `https://github.com/apps/${encodeURIComponent(this.deps.appSlug)}/installations/new`;
  }

  async accounts(): Promise<{ installations: GithubInstallation[]; installUrl: string }> {
    const login = await this.signedIn();
    return {
      installations: await this.github(() => listInstallations(login.accessToken, this.deps.http)),
      installUrl: this.installUrl(),
    };
  }

  /** A private repository in `owner`, set as the project's `origin` and recorded. */
  async createRepository(owner: string): Promise<GithubLocalState> {
    const login = await this.signedIn();
    // Everything local first: nothing is created on GitHub that git could not then push.
    if (!(await gitReady(this.deps.workdir))) throw new GithubLocalError(PUSH_COPY.noGit);
    const remote = await readOrigin(this.deps.workdir);
    if (remote) {
      throw new GithubLocalError(githubOrigin(remote) ? LOCAL_GITHUB_COPY.hasOrigin : LOCAL_GITHUB_COPY.notGithubOrigin);
    }
    const refusal = await this.gitStep(() => prepareLocalRepository(this.deps.workdir));
    if (refusal) throw new GithubLocalError(refusal);
    const installations = await this.github(() => listInstallations(login.accessToken, this.deps.http));
    const account = installations.find((i) => i.login.toLowerCase() === owner.toLowerCase());
    if (!account) throw new GithubLocalError(LOCAL_GITHUB_COPY.notInstalled(owner));
    const repo = await this.github(() =>
      createPrivateRepository(login.accessToken, account, this.suggestedName(), this.deps.http),
    );
    await this.gitStep(() =>
      workspaceGit(this.deps.workdir, ["remote", "add", "origin", `https://github.com/${repo.owner}/${repo.name}.git`]),
    );
    return this.record({ owner: repo.owner, name: repo.name, url: repo.url });
  }

  /** The project's own GitHub `origin`, when the user's token reaches it. */
  async adoptOrigin(): Promise<GithubLocalState> {
    const login = await this.signedIn();
    const { remote, origin, declared } = await this.linked();
    // No origin: the repository package.json names, set as origin over HTTPS.
    const target = origin ?? (remote ? undefined : declared);
    if (!target) {
      throw new GithubLocalError(remote ? LOCAL_GITHUB_COPY.notGithubOrigin : LOCAL_GITHUB_COPY.noOrigin);
    }
    if (!remote && !(await gitReady(this.deps.workdir))) throw new GithubLocalError(PUSH_COPY.noGit);
    const repo = await this.github(() => getRepository(login.accessToken, target.owner, target.name, this.deps.http));
    if (!repo) throw new GithubLocalError(LOCAL_GITHUB_COPY.unreachable(target.owner, target.name));
    if (repo.canPush === false) throw new GithubLocalError(LOCAL_GITHUB_COPY.cannotPush(repo.owner, repo.name));
    if (!remote) {
      const refusal = await this.gitStep(() => prepareLocalRepository(this.deps.workdir));
      if (refusal) throw new GithubLocalError(refusal);
      await this.gitStep(() =>
        workspaceGit(this.deps.workdir, ["remote", "add", "origin", githubHttpsUrl(repo)]),
      );
      await this.startFromGithub(repo, login.accessToken);
    }
    return this.record({ owner: repo.owner, name: repo.name, url: repo.url });
  }

  async push(): Promise<PushResult> {
    const { remote, origin, repository } = await this.linked();
    if (!repository) {
      return { ok: false, error: remote && !origin ? LOCAL_GITHUB_COPY.notGithubOrigin : LOCAL_GITHUB_COPY.repositoryFirst };
    }
    let login: StoredGithubLogin;
    try {
      login = await this.signedIn();
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
    // An SSH origin is pushed over HTTPS with the token, and stays as it is.
    const result = await (this.deps.push ?? pushProject)({
      workdir: this.deps.workdir,
      token: login.accessToken,
      ...(remote && !remote.trim().startsWith("https://") ? { remote: githubHttpsUrl(repository) } : {}),
      author: { name: login.name ?? login.login, email: `${login.id}+${login.login}@users.noreply.github.com` },
    });
    if (result.ok) this.lastPush = { at: new Date(this.now()).toISOString(), sha: result.sha };
    return result;
  }

  /** The project's repository as Renown's `attachRepository` takes it: GitHub's id and the
   * signed-in token, which Renown uses once to check admin. Undefined without a sign-in, a
   * linked repository, or an answer from GitHub. */
  async repositoryProof(): Promise<RepositoryProof | undefined> {
    if (this.unavailable()) return undefined;
    const { repository } = await this.linked();
    if (!repository) return undefined;
    const login = await this.signedIn().catch(() => undefined);
    if (!login) return undefined;
    const repo = await getRepository(login.accessToken, repository.owner, repository.name, this.deps.http).catch(
      () => undefined,
    );
    if (!repo) return undefined;
    return {
      repositoryId: String(repo.id),
      repository: `${repo.owner}/${repo.name}`,
      productionBranch: MAIN_BRANCH,
      token: login.accessToken,
    };
  }

  /** A project with no commits yet (a downloaded copy) starts from GitHub's history: its
   * branch points at GitHub's main and every file on disk stays, so the next Push commits the
   * differences on top. A project with commits of its own is never moved. */
  private async startFromGithub(repo: { owner: string; name: string }, token: string): Promise<void> {
    const workdir = this.deps.workdir;
    const hasCommits = await workspaceGit(workdir, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]).then(
      () => true,
      () => false,
    );
    if (hasCommits) return;
    const url = (this.deps.fetchUrlFor ?? githubHttpsUrl)(repo);
    try {
      await workspaceGit(workdir, ["fetch", "-q", url, `+refs/heads/${MAIN_BRANCH}:refs/remotes/origin/${MAIN_BRANCH}`], {
        env: tokenEnv(token),
        config: ["-c", "credential.helper="],
        timeoutMs: 120_000,
      });
    } catch {
      return; // An empty repository has no main yet: the first Push starts it.
    }
    await this.gitStep(() => workspaceGit(workdir, ["reset", "-q", "--mixed", `refs/remotes/origin/${MAIN_BRANCH}`]));
  }

  /** The project's GitHub repository: the one package.json names when origin names it too,
   * else the one connected here before (`.ph/vetra-github.json`) when origin names it. */
  private async linked(): Promise<{
    remote?: string;
    origin?: { owner: string; name: string };
    declared?: { owner: string; name: string };
    repository?: ProjectRepository;
  }> {
    const remote = await readOrigin(this.deps.workdir);
    const origin = githubOrigin(remote ?? "");
    const declared = readPackageRepository(this.deps.workdir);
    const record = readProjectRepository(this.deps.workdir);
    const repository =
      origin && declared && sameRepo(declared, origin)
        ? { owner: declared.owner, name: declared.name, url: `https://github.com/${declared.owner}/${declared.name}` }
        : origin && record && sameRepo(record, origin)
          ? record
          : undefined;
    return { remote, origin, declared, repository };
  }

  private async record(repo: ProjectRepository): Promise<GithubLocalState> {
    writeProjectRepository(this.deps.workdir, repo);
    // Committed with the project, so a clone knows its repository.
    writePackageRepository(this.deps.workdir, repo);
    // Best effort: a Studio without a package document still has its repository.
    await this.deps.recordPackageUrl?.(repo.url).catch(() => undefined);
    return this.state();
  }

  /** A git step whose failure is said in plain words. */
  private async gitStep<T>(step: () => Promise<T>): Promise<T> {
    try {
      return await step();
    } catch (error) {
      const reason = error instanceof Error ? error.message.replace(/^git \S+ failed:\s*/, "") : String(error);
      throw new GithubLocalError(`Studio couldn't set up git in this project: ${reason}`);
    }
  }

  /** A GitHub call whose refusal is said in plain words. */
  private async github<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof GithubApiError) throw new GithubLocalError(error.message);
      throw new GithubLocalError(LOCAL_GITHUB_COPY.noAnswer);
    }
  }
}

function sameRepo(a: { owner: string; name: string }, b: { owner: string; name: string }): boolean {
  return a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();
}

const studioGithubs = new Map<string, LocalGithub>();

/** The Studio run's one GitHub connection for `workdir`, made by the preview-server trigger. */
export function studioLocalGithub(workdir: string): LocalGithub | undefined {
  return studioGithubs.get(workdir);
}

/** Keeps the Studio run's GitHub connection for `workdir` (the preview-server trigger's setup). */
export function setStudioLocalGithub(workdir: string, github: LocalGithub | undefined): void {
  if (github) studioGithubs.set(workdir, github);
  else studioGithubs.delete(workdir);
}
