import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GithubLocalError, LocalGithub, type LocalGithubDeps } from "../../src/github-local/local-github.js";
import { readProjectRepository, writeProjectRepository } from "../../src/github-local/project-record.js";
import { githubAccessToken, githubTokenFile, writeGithubLogin } from "../../src/github-local/token-store.js";
import { fakeGithub, json } from "./fake-github.js";

const CLIENT = "Iv1.test";
const NOW = 1_700_000_000_000;
const DEVICE = "POST https://github.com/login/device/code";
const TOKEN = "POST https://github.com/login/oauth/access_token";
const USER = "GET https://api.github.com/user";

let root: string;
let workdir: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vetra-gh-local-"));
  workdir = join(root, "project");
  mkdirSync(workdir);
  writeFileSync(join(workdir, "package.json"), '{ "name": "@acme/pizza-plaza" }\n');
  env = { PH_IDENTITY_HOME: join(root, "ph", "identities") };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const deviceCode = json({
  device_code: "dc",
  user_code: "ABCD-1234",
  verification_uri: "https://github.com/login/device",
  expires_in: 900,
  interval: 5,
});
const tokens = json({
  access_token: "ghu_access",
  expires_in: 28800,
  refresh_token: "ghr_refresh",
  refresh_token_expires_in: 15897600,
});

function local(gh: { fetch: typeof fetch }, more: Partial<LocalGithubDeps> = {}) {
  return new LocalGithub({
    workdir,
    cloud: false,
    clientId: CLIENT,
    appSlug: "vetra-studio",
    http: { fetch: gh.fetch },
    env,
    now: () => NOW,
    pollDelay: async () => undefined,
    ...more,
  });
}

function stored() {
  return {
    accessToken: "ghu_access",
    accessExpiresAt: NOW + 3_600_000,
    refreshToken: "ghr_refresh",
    refreshExpiresAt: NOW + 100 * 86_400_000,
    login: "octocat",
    id: 42,
    name: "Octo Cat",
  };
}

function signIn() {
  writeGithubLogin(CLIENT, stored(), env);
}

const git = (...args: string[]) => execFileSync("git", args, { cwd: workdir, encoding: "utf8" }).trim();

describe("GitHub in a local Studio", () => {
  it("is unavailable in a hosted Studio and without a client id", async () => {
    const gh = fakeGithub({});
    expect(await local(gh, { cloud: true }).state()).toEqual({ kind: "unavailable", reason: "hosted" });
    expect(await local(gh, { clientId: undefined }).state()).toEqual({ kind: "unavailable", reason: "no-client-id" });
    expect(await local(gh, { cloud: true }).connect()).toEqual({ kind: "unavailable", reason: "hosted" });
    expect(gh.requests).toEqual([]);
  });

  it("connects through the device flow and keeps the login", async () => {
    const gh = fakeGithub({
      [DEVICE]: deviceCode,
      [TOKEN]: [json({ error: "authorization_pending" }), tokens],
      [USER]: json({ id: 42, login: "octocat", name: "Octo Cat" }),
    });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const github = local(gh, { pollDelay: () => gate });
    expect(await github.connect()).toEqual({
      kind: "waiting",
      userCode: "ABCD-1234",
      verificationUri: "https://github.com/login/device",
      expiresAt: new Date(NOW + 900_000).toISOString(),
    });
    release();
    await vi.waitFor(async () => expect((await github.state()).kind).toBe("connected"));
    expect(await github.state()).toMatchObject({ kind: "connected", login: "octocat", suggestedName: "pizza-plaza" });
    expect(existsSync(githubTokenFile(CLIENT, env))).toBe(true);
  });

  it("ends the device flow with a plain message when the code expires or is denied", async () => {
    const delays: number[] = [];
    const slow = fakeGithub({
      [DEVICE]: deviceCode,
      [TOKEN]: [json({ error: "slow_down" }), json({ error: "expired_token" })],
    });
    const github = local(slow, { pollDelay: async (ms) => void delays.push(ms) });
    await github.connect();
    await vi.waitFor(async () => expect((await github.state()).kind).toBe("not-connected"));
    expect(delays).toEqual([5000, 10000]);
    expect(await github.state()).toEqual({
      kind: "not-connected",
      error: "The code expired before it was entered. Connect again.",
    });

    const denied = local(fakeGithub({ [DEVICE]: deviceCode, [TOKEN]: json({ error: "access_denied" }) }));
    await denied.connect();
    await vi.waitFor(async () =>
      expect(await denied.state()).toEqual({ kind: "not-connected", error: "GitHub sign-in was cancelled." }),
    );
  });

  it("creates the private repository, sets origin, and records it", async () => {
    signIn();
    const recordPackageUrl = vi.fn(async () => undefined);
    const gh = fakeGithub({
      "GET https://api.github.com/user/installations?per_page=100": json({
        installations: [{ id: 7, account: { login: "acme", type: "Organization" }, repository_selection: "all" }],
      }),
      "POST https://api.github.com/orgs/acme/repos": (req) =>
        Response.json(
          {
            id: 99,
            name: (req.body as { name: string }).name,
            owner: { login: "acme" },
            html_url: "https://github.com/acme/pizza-plaza",
          },
          { status: 201 },
        ),
    });
    const state = await local(gh, { recordPackageUrl }).createRepository("acme");
    expect(git("remote", "get-url", "origin")).toBe("https://github.com/acme/pizza-plaza.git");
    expect(readProjectRepository(workdir)).toEqual({
      owner: "acme",
      name: "pizza-plaza",
      url: "https://github.com/acme/pizza-plaza",
    });
    expect(recordPackageUrl).toHaveBeenCalledWith("https://github.com/acme/pizza-plaza");
    expect(state).toMatchObject({
      kind: "connected",
      repository: { owner: "acme", name: "pizza-plaza", url: "https://github.com/acme/pizza-plaza" },
    });
    await expect(local(gh).createRepository("someone-else")).rejects.toBeInstanceOf(GithubLocalError);
  });

  it("adopts an existing GitHub origin the user can reach", async () => {
    signIn();
    git("init", "-q", "-b", "main");
    git("remote", "add", "origin", "https://github.com/acme/app.git");
    const reachable = fakeGithub({
      "GET https://api.github.com/repos/acme/app": json({
        id: 5,
        name: "app",
        owner: { login: "acme" },
        html_url: "https://github.com/acme/app",
      }),
    });
    expect(await local(reachable).adoptOrigin()).toMatchObject({
      kind: "connected",
      repository: { owner: "acme", name: "app", url: "https://github.com/acme/app" },
    });

    rmSync(join(workdir, ".ph"), { recursive: true, force: true });
    const hidden = fakeGithub({ "GET https://api.github.com/repos/acme/app": json({ message: "Not Found" }, 404) });
    await expect(local(hidden).adoptOrigin()).rejects.toThrow(
      "The Vetra Studio app can't reach acme/app. Install it on that account, then try again.",
    );
    expect(readProjectRepository(workdir)).toBeUndefined();
  });

  it("pushes as the signed-in user to the recorded repository", async () => {
    signIn();
    const push = vi.fn(async () => ({ ok: true as const, sha: "3f2a9c1" }));
    const github = local(fakeGithub({}), { push });
    expect(await github.push()).toEqual({ ok: false, error: "Connect a repository first." });

    git("init", "-q", "-b", "main");
    git("remote", "add", "origin", "https://github.com/acme/pizza-plaza.git");
    writeProjectRepository(workdir, { owner: "acme", name: "pizza-plaza", url: "https://github.com/acme/pizza-plaza" });
    expect(await github.push()).toEqual({ ok: true, sha: "3f2a9c1" });
    expect(push).toHaveBeenCalledWith({
      workdir,
      token: "ghu_access",
      author: { name: "Octo Cat", email: "42+octocat@users.noreply.github.com" },
    });
    expect(await github.state()).toMatchObject({ lastPush: { at: new Date(NOW).toISOString(), sha: "3f2a9c1" } });
  });

  it("disconnect deletes the login on this computer only", async () => {
    signIn();
    writeProjectRepository(workdir, { owner: "acme", name: "pizza-plaza", url: "https://github.com/acme/pizza-plaza" });
    expect(await local(fakeGithub({})).disconnect()).toEqual({ kind: "not-connected" });
    expect(existsSync(githubTokenFile(CLIENT, env))).toBe(false);
    expect(JSON.parse(readFileSync(join(workdir, ".ph", "vetra-github.json"), "utf8"))).toMatchObject({ owner: "acme" });
  });

  it("checks git before creating anything on GitHub", async () => {
    signIn();
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(bin, "git"), 0o755);
    const gh = fakeGithub({});
    vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
    try {
      await expect(local(gh).createRepository("acme")).rejects.toThrow(
        "Studio needs git to save to GitHub. Install git, then try again.",
      );
    } finally {
      vi.unstubAllEnvs();
    }
    expect(gh.requests).toEqual([]);
  });

  it("says plainly when the project's origin is SSH or another host", async () => {
    signIn();
    git("init", "-q", "-b", "main");
    git("remote", "add", "origin", "git@gitlab.com:acme/app.git");
    const gh = fakeGithub({});
    expect(await local(gh).state()).toEqual({
      kind: "connected",
      login: "octocat",
      suggestedName: "pizza-plaza",
      installUrl: "https://github.com/apps/vetra-studio/installations/new",
      otherOrigin: true,
    });
    await expect(local(gh).createRepository("acme")).rejects.toThrow(
      "This project's origin isn't on github.com; Studio leaves it as it is.",
    );
    expect(git("remote", "get-url", "origin")).toBe("git@gitlab.com:acme/app.git");
    expect(gh.requests).toEqual([]);
  });

  it("says plainly when GitHub doesn't answer a refresh", async () => {
    writeGithubLogin(CLIENT, { ...stored(), accessExpiresAt: NOW + 60_000 }, env);
    const gh = fakeGithub({
      [TOKEN]: () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect(local(gh).accounts()).rejects.toThrow(new GithubLocalError("GitHub didn't answer. Try again."));
  });

  it("a sign-out wins over a refresh still running", async () => {
    writeGithubLogin(CLIENT, { ...stored(), accessExpiresAt: NOW + 60_000 }, env);
    const gh = fakeGithub({
      [TOKEN]: async () => {
        await new Promise((r) => setTimeout(r, 300));
        return tokens();
      },
    });
    const refreshing = githubAccessToken(CLIENT, { http: { fetch: gh.fetch }, env, now: () => NOW });
    await new Promise((r) => setTimeout(r, 50));
    await local(gh).disconnect();
    await refreshing;
    expect(existsSync(githubTokenFile(CLIENT, env))).toBe(false);
  });

  it("a Cancel while GitHub says who signed in keeps nothing", async () => {
    const gh = fakeGithub({
      [DEVICE]: deviceCode,
      [TOKEN]: tokens,
      [USER]: async () => {
        await github.cancel();
        return Response.json({ id: 42, login: "octocat", name: "Octo Cat" });
      },
    });
    const github = local(gh);
    await github.connect();
    await vi.waitFor(() => expect(gh.requests.some((r) => r.url.endsWith("/user"))).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(existsSync(githubTokenFile(CLIENT, env))).toBe(false);
    expect(await github.state()).toEqual({ kind: "not-connected" });
  });

  it("leaves a project inside another git repository alone", async () => {
    signIn();
    execFileSync("git", ["init", "-q", "-b", "main", root]);
    const gh = fakeGithub({});
    await expect(local(gh).createRepository("acme")).rejects.toThrow(
      "This project sits inside another git repository; Studio connects a project that is its own repository.",
    );
    expect(existsSync(join(workdir, ".git"))).toBe(false);
    expect(gh.requests).toEqual([]);
  });

  it("checks the branch before creating anything on GitHub", async () => {
    signIn();
    git("init", "-q", "-b", "dev");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "first");
    const gh = fakeGithub({});
    await expect(local(gh).createRepository("acme")).rejects.toThrow("Studio pushes main; this project is on dev.");
    expect(gh.requests).toEqual([]);
  });

  it("Create renames an unpushed master to main", async () => {
    signIn();
    git("init", "-q", "-b", "master");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "ph init");
    const gh = fakeGithub({
      "GET https://api.github.com/user/installations?per_page=100": json({
        installations: [{ id: 7, account: { login: "acme", type: "Organization" }, repository_selection: "all" }],
      }),
      "POST https://api.github.com/orgs/acme/repos": json(
        { id: 99, name: "pizza-plaza", owner: { login: "acme" }, html_url: "https://github.com/acme/pizza-plaza" },
        201,
      ),
    });
    await local(gh).createRepository("acme");
    expect(git("symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(git("remote", "get-url", "origin")).toBe("https://github.com/acme/pizza-plaza.git");
  });

  it("names the install page in the state", async () => {
    signIn();
    expect(await local(fakeGithub({})).state()).toMatchObject({
      kind: "connected",
      installUrl: "https://github.com/apps/vetra-studio/installations/new",
    });
  });

  it("pushes an SSH clone over HTTPS without touching origin", async () => {
    signIn();
    git("init", "-q", "-b", "main");
    git("remote", "add", "origin", "git@github.com:acme/pizza-plaza.git");
    writeProjectRepository(workdir, { owner: "acme", name: "pizza-plaza", url: "https://github.com/acme/pizza-plaza" });
    const push = vi.fn(async () => ({ ok: true as const, sha: "abc1234" }));
    expect(await local(fakeGithub({}), { push }).push()).toEqual({ ok: true, sha: "abc1234" });
    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({ remote: "https://github.com/acme/pizza-plaza.git" }),
    );
    expect(git("remote", "get-url", "origin")).toBe("git@github.com:acme/pizza-plaza.git");
  });

  describe("a clone, through package.json", () => {
    const REPOSITORY = { type: "git", url: "git+https://github.com/acme/pizza-plaza.git" };
    const pkg = () => JSON.parse(readFileSync(join(workdir, "package.json"), "utf8")) as Record<string, unknown>;
    const installed = json({
      installations: [{ id: 7, account: { login: "acme", type: "Organization" }, repository_selection: "all" }],
    });
    const created = json(
      { id: 99, name: "pizza-plaza", owner: { login: "acme" }, html_url: "https://github.com/acme/pizza-plaza" },
      201,
    );
    const reachable = json({
      id: 99,
      name: "pizza-plaza",
      owner: { login: "acme" },
      html_url: "https://github.com/acme/pizza-plaza",
    });

    it("writes the repository into package.json and keeps the rest", async () => {
      signIn();
      writeFileSync(
        join(workdir, "package.json"),
        '{"name":"@acme/pizza-plaza","version":"1.0.0","scripts":{"build":"tsc"}}',
      );
      await local(
        fakeGithub({
          "GET https://api.github.com/user/installations?per_page=100": installed,
          "POST https://api.github.com/orgs/acme/repos": created,
        }),
      ).createRepository("acme");
      expect(pkg()).toEqual({
        name: "@acme/pizza-plaza",
        version: "1.0.0",
        scripts: { build: "tsc" },
        repository: REPOSITORY,
      });
      const text = readFileSync(join(workdir, "package.json"), "utf8");
      expect(text.endsWith("}\n")).toBe(true);
      expect(text).toContain('\n  "name": "@acme/pizza-plaza"');
    });

    it("a clone with the repository in package.json is connected without a click", async () => {
      signIn();
      writeFileSync(join(workdir, "package.json"), `${JSON.stringify({ name: "pizza-plaza", repository: REPOSITORY }, null, 2)}\n`);
      git("init", "-q", "-b", "main");
      git("remote", "add", "origin", "git@github.com:acme/pizza-plaza.git");
      expect(await local(fakeGithub({})).state()).toMatchObject({
        kind: "connected",
        repository: { owner: "acme", name: "pizza-plaza", url: "https://github.com/acme/pizza-plaza" },
      });
    });

    it.each([
      ["github:acme/pizza-plaza"],
      ["acme/pizza-plaza"],
      ["https://github.com/acme/pizza-plaza"],
      [{ type: "git", url: "git+ssh://git@github.com/acme/pizza-plaza.git" }],
    ])("reads the repository field in its usual forms: %j", async (repository) => {
      signIn();
      writeFileSync(join(workdir, "package.json"), JSON.stringify({ name: "pizza-plaza", repository }));
      git("init", "-q", "-b", "main");
      git("remote", "add", "origin", "https://github.com/acme/pizza-plaza.git");
      expect(await local(fakeGithub({})).state()).toMatchObject({
        repository: { owner: "acme", name: "pizza-plaza" },
      });
    });

    it("a repository field naming another repository connects nothing", async () => {
      signIn();
      writeFileSync(join(workdir, "package.json"), JSON.stringify({ name: "x", repository: "github:acme/other" }));
      git("init", "-q", "-b", "main");
      git("remote", "add", "origin", "https://github.com/acme/pizza-plaza.git");
      const state = await local(fakeGithub({})).state();
      expect(state).not.toHaveProperty("repository");
      expect(state).toMatchObject({ origin: { owner: "acme", name: "pizza-plaza" } });
    });

    it("offers Use from package.json when there is no origin", async () => {
      signIn();
      writeFileSync(join(workdir, "package.json"), JSON.stringify({ name: "pizza-plaza", repository: REPOSITORY }));
      const gh = fakeGithub({ "GET https://api.github.com/repos/acme/pizza-plaza": reachable });
      const offered = await local(gh).state();
      expect(offered).toMatchObject({ declared: { owner: "acme", name: "pizza-plaza" } });
      expect(offered).not.toHaveProperty("origin");
      expect(await local(gh).adoptOrigin()).toMatchObject({
        repository: { owner: "acme", name: "pizza-plaza" },
      });
      expect(git("remote", "get-url", "origin")).toBe("https://github.com/acme/pizza-plaza.git");
    });

    it("Use refuses a repository the account cannot push to", async () => {
      signIn();
      git("init", "-q", "-b", "main");
      git("remote", "add", "origin", "https://github.com/acme/app.git");
      const readOnly = fakeGithub({
        "GET https://api.github.com/repos/acme/app": json({
          id: 5,
          name: "app",
          owner: { login: "acme" },
          html_url: "https://github.com/acme/app",
          permissions: { pull: true, push: false },
        }),
      });
      await expect(local(readOnly).adoptOrigin()).rejects.toThrow("Your GitHub account can't push to acme/app.");
      expect(readProjectRepository(workdir)).toBeUndefined();
    });

    it("Use on a downloaded copy starts from GitHub's history and keeps the files", async () => {
      signIn();
      // GitHub's side: a repository with one commit on main.
      const bare = join(root, "github.git");
      const seed = join(root, "seed");
      execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
      execFileSync("git", ["clone", "-q", bare, seed]);
      writeFileSync(join(seed, "README.md"), "from GitHub\n");
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@e", "commit", "-q", "--allow-empty", "-m", "first"], { cwd: seed });
      execFileSync("git", ["add", "-A"], { cwd: seed });
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@e", "commit", "-q", "-m", "readme"], { cwd: seed });
      execFileSync("git", ["push", "-q", "origin", "main"], { cwd: seed });
      const githubMain = execFileSync("git", ["rev-parse", "main"], { cwd: bare, encoding: "utf8" }).trim();
      // The downloaded copy: the files, no .git.
      writeFileSync(join(workdir, "package.json"), JSON.stringify({ name: "pizza-plaza", repository: REPOSITORY }));
      writeFileSync(join(workdir, "README.md"), "from GitHub, edited\n");
      const gh = fakeGithub({ "GET https://api.github.com/repos/acme/pizza-plaza": reachable });
      await local(gh, { fetchUrlFor: () => bare }).adoptOrigin();
      expect(git("rev-parse", "HEAD")).toBe(githubMain);
      expect(git("remote", "get-url", "origin")).toBe("https://github.com/acme/pizza-plaza.git");
      expect(readFileSync(join(workdir, "README.md"), "utf8")).toBe("from GitHub, edited\n");
      expect(git("status", "--porcelain")).toContain("README.md");
    });
  });
});
