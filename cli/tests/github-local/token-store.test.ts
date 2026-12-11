import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  githubAccessToken,
  githubTokenFile,
  readGithubLogin,
  writeGithubLogin,
  type StoredGithubLogin,
} from "../../src/github-local/token-store.js";
import { fakeGithub, json } from "./fake-github.js";

const CLIENT = "Iv1.test";
const NOW = 1_700_000_000_000;
const TOKEN = "POST https://github.com/login/oauth/access_token";

let root: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vetra-gh-store-"));
  env = { PH_IDENTITY_HOME: join(root, "ph", "identities") };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function login(accessExpiresAt: number): StoredGithubLogin {
  return {
    accessToken: "ghu_old",
    accessExpiresAt,
    refreshToken: "ghr_old",
    refreshExpiresAt: NOW + 100 * 86_400_000,
    login: "octocat",
    id: 42,
    name: "Octo Cat",
  };
}

describe("the GitHub login on this computer", () => {
  it("keeps the login in a 0600 file beside ph's identities", () => {
    writeGithubLogin(CLIENT, login(NOW + 3_600_000), env);
    const file = githubTokenFile(CLIENT, env);
    expect(file).toBe(join(root, "ph", "github", `${CLIENT}.json`));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(root, "ph", "github")).mode & 0o777).toBe(0o700);
    expect(readGithubLogin(CLIENT, env)?.login).toBe("octocat");
  });

  it("returns a fresh token without refreshing", async () => {
    writeGithubLogin(CLIENT, login(NOW + 10 * 60_000), env);
    const gh = fakeGithub({});
    const held = await githubAccessToken(CLIENT, { http: { fetch: gh.fetch }, env, now: () => NOW });
    expect(held?.accessToken).toBe("ghu_old");
    expect(gh.requests).toHaveLength(0);
  });

  it("refreshes once when two callers find the token stale", async () => {
    writeGithubLogin(CLIENT, login(NOW + 60_000), env);
    const gh = fakeGithub({
      [TOKEN]: async () => {
        await new Promise((r) => setTimeout(r, 50));
        return Response.json({
          access_token: "ghu_new",
          expires_in: 28800,
          refresh_token: "ghr_new",
          refresh_token_expires_in: 15897600,
        });
      },
    });
    const deps = { http: { fetch: gh.fetch }, env, now: () => NOW };
    const [a, b] = await Promise.all([githubAccessToken(CLIENT, deps), githubAccessToken(CLIENT, deps)]);
    expect(gh.requests).toHaveLength(1);
    expect(a?.accessToken).toBe("ghu_new");
    expect(b?.accessToken).toBe("ghu_new");
    expect(readGithubLogin(CLIENT, env)).toMatchObject({ refreshToken: "ghr_new", login: "octocat" });
  });

  it("forgets a login whose refresh GitHub refuses", async () => {
    writeGithubLogin(CLIENT, login(NOW + 60_000), env);
    const gh = fakeGithub({ [TOKEN]: json({ error: "bad_refresh_token" }) });
    expect(await githubAccessToken(CLIENT, { http: { fetch: gh.fetch }, env, now: () => NOW })).toBeUndefined();
    expect(existsSync(githubTokenFile(CLIENT, env))).toBe(false);
  });

  it("holds nothing before a sign-in", async () => {
    expect(await githubAccessToken(CLIENT, { env, now: () => NOW })).toBeUndefined();
  });

  it("keeps going when its lock is taken away mid-refresh", { timeout: 5000 }, async () => {
    writeGithubLogin(CLIENT, login(NOW + 60_000), env);
    const lockDir = `${githubTokenFile(CLIENT, env)}.lock`;
    const gh = fakeGithub({
      [TOKEN]: async () => {
        // Another process (or a sleeping laptop) loses this lock while GitHub answers.
        rmSync(lockDir, { recursive: true, force: true });
        // proper-lockfile checks a held lock at most once a second.
        await new Promise((r) => setTimeout(r, 1600));
        return Response.json({
          access_token: "ghu_new",
          expires_in: 28800,
          refresh_token: "ghr_new",
          refresh_token_expires_in: 15897600,
        });
      },
    });
    const held = await githubAccessToken(CLIENT, {
      http: { fetch: gh.fetch },
      env,
      now: () => NOW,
      lock: { update: 1000 },
    });
    expect(held?.accessToken).toBe("ghu_new");
  });

  it("leaves no copy of the sign-in behind when the write fails", () => {
    const file = githubTokenFile(CLIENT, env);
    // Something in the way of the file.
    mkdirSync(file, { recursive: true });
    expect(() => writeGithubLogin(CLIENT, login(NOW + 3_600_000), env)).toThrow();
    expect(readdirSync(dirname(file))).toEqual([basename(file)]);
  });
});
