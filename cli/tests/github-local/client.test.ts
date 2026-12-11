import { describe, expect, it } from "vitest";
import {
  createPrivateRepository,
  GithubApiError,
  GithubRefreshRefused,
  pollDeviceToken,
  refreshTokens,
  repoSlug,
  requestDeviceCode,
} from "../../src/github-local/client.js";
import { fakeGithub, json } from "./fake-github.js";

const CLIENT = "Iv1.test";
const NOW = 1_700_000_000_000;
const DEVICE = "POST https://github.com/login/device/code";
const TOKEN = "POST https://github.com/login/oauth/access_token";

const tokens = {
  access_token: "ghu_access",
  expires_in: 28800,
  refresh_token: "ghr_refresh",
  refresh_token_expires_in: 15897600,
  token_type: "bearer",
};

describe("the device flow", () => {
  it("asks for a device code with the client id only", async () => {
    const gh = fakeGithub({
      [DEVICE]: json({
        device_code: "dc",
        user_code: "ABCD-1234",
        verification_uri: "https://github.com/login/device",
        expires_in: 900,
        interval: 5,
      }),
    });
    expect(await requestDeviceCode(CLIENT, { fetch: gh.fetch }, NOW)).toEqual({
      deviceCode: "dc",
      userCode: "ABCD-1234",
      verificationUri: "https://github.com/login/device",
      expiresAt: NOW + 900_000,
      intervalMs: 5000,
    });
    expect(gh.requests[0].body).toEqual({ client_id: CLIENT });
    expect(gh.requests[0].headers.accept).toBe("application/json");
    expect(JSON.stringify(gh.requests)).not.toContain("client_secret");
  });

  it("reads the device poll's answers", async () => {
    const poll = async (answer: unknown) =>
      pollDeviceToken(CLIENT, "dc", { fetch: fakeGithub({ [TOKEN]: json(answer) }).fetch }, NOW);
    expect(await poll({ error: "authorization_pending" })).toEqual({ kind: "pending" });
    expect(await poll({ error: "slow_down", interval: 10 })).toEqual({ kind: "slow-down" });
    expect(await poll({ error: "expired_token" })).toMatchObject({ kind: "failed", reason: "expired" });
    expect(await poll({ error: "access_denied" })).toMatchObject({ kind: "failed", reason: "denied" });
    expect(await poll({ error: "device_flow_disabled" })).toMatchObject({ kind: "failed", reason: "disabled" });
    expect(await poll(tokens)).toEqual({
      kind: "done",
      tokens: {
        accessToken: "ghu_access",
        accessExpiresAt: NOW + 28_800_000,
        refreshToken: "ghr_refresh",
        refreshExpiresAt: NOW + 15_897_600_000,
      },
    });
    const gh = fakeGithub({ [TOKEN]: json({ error: "authorization_pending" }) });
    await pollDeviceToken(CLIENT, "dc", { fetch: gh.fetch }, NOW);
    expect(gh.requests[0].body).toEqual({
      client_id: CLIENT,
      device_code: "dc",
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
  });

  it("refreshes without a client secret, and says when GitHub refuses", async () => {
    const gh = fakeGithub({ [TOKEN]: json(tokens) });
    expect(await refreshTokens(CLIENT, "ghr_old", { fetch: gh.fetch }, NOW)).toMatchObject({
      accessToken: "ghu_access",
      refreshToken: "ghr_refresh",
    });
    expect(gh.requests[0].body).toEqual({ client_id: CLIENT, grant_type: "refresh_token", refresh_token: "ghr_old" });
    const refused = fakeGithub({ [TOKEN]: json({ error: "bad_refresh_token" }) });
    await expect(refreshTokens(CLIENT, "ghr_old", { fetch: refused.fetch }, NOW)).rejects.toBeInstanceOf(
      GithubRefreshRefused,
    );
  });
});

describe("the repository", () => {
  const taken = () =>
    Response.json(
      { message: "Repository creation failed.", errors: [{ field: "name", message: "name already exists on this account" }] },
      { status: 422 },
    );
  const created = (owner: string) => (req: { body: unknown }) => {
    const name = (req.body as { name: string }).name;
    return Response.json(
      { id: 99, name, owner: { login: owner }, html_url: `https://github.com/${owner}/${name}` },
      { status: 201 },
    );
  };

  it("names the repository after the package and steps past taken names", async () => {
    expect(repoSlug("@acme/Pizza Plaza")).toBe("pizza-plaza");
    expect(repoSlug("---")).toBe("vetra-project");
    const org = { id: 7, login: "acme", type: "Organization" as const, selected: false };
    const gh = fakeGithub({ "POST https://api.github.com/orgs/acme/repos": [taken, taken, created("acme")] });
    expect(await createPrivateRepository("ghu_x", org, "pizza-plaza", { fetch: gh.fetch })).toEqual({
      id: 99,
      owner: "acme",
      name: "pizza-plaza-3",
      url: "https://github.com/acme/pizza-plaza-3",
    });
    expect(gh.requests.map((r) => (r.body as { name: string }).name)).toEqual([
      "pizza-plaza",
      "pizza-plaza-2",
      "pizza-plaza-3",
    ]);
    expect(gh.requests[0].body).toMatchObject({ private: true, auto_init: false });
    expect(gh.requests[0].headers.authorization).toBe("Bearer ghu_x");

    const user = { id: 8, login: "octocat", type: "User" as const, selected: false };
    const mine = fakeGithub({ "POST https://api.github.com/user/repos": created("octocat") });
    await createPrivateRepository("ghu_x", user, "pizza-plaza", { fetch: mine.fetch });
    expect(mine.requests).toHaveLength(1);

    const full = fakeGithub({ "POST https://api.github.com/orgs/acme/repos": taken });
    const failure = createPrivateRepository("ghu_x", org, "pizza-plaza", { fetch: full.fetch });
    await expect(failure).rejects.toBeInstanceOf(GithubApiError);
    await expect(failure).rejects.toThrow(/acme/);
    expect(full.requests).toHaveLength(10);
  });

  it("adds the new repository to a selected-repositories installation", async () => {
    const selected = { id: 7, login: "acme", type: "Organization" as const, selected: true };
    const gh = fakeGithub({
      "POST https://api.github.com/orgs/acme/repos": created("acme"),
      "PUT https://api.github.com/user/installations/7/repositories/99": () => new Response(null, { status: 204 }),
    });
    await createPrivateRepository("ghu_x", selected, "pizza-plaza", { fetch: gh.fetch });
    expect(gh.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "POST https://api.github.com/orgs/acme/repos",
      "PUT https://api.github.com/user/installations/7/repositories/99",
    ]);
    const all = fakeGithub({ "POST https://api.github.com/orgs/acme/repos": created("acme") });
    await createPrivateRepository("ghu_x", { ...selected, selected: false }, "pizza-plaza", { fetch: all.fetch });
    expect(all.requests).toHaveLength(1);
  });

  it("gives up on GitHub after the time limit", { timeout: 3000 }, async () => {
    const hang = ((_input: string | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error)),
      )) as typeof globalThis.fetch;
    await expect(requestDeviceCode(CLIENT, { fetch: hang, timeoutMs: 50 }, NOW)).rejects.toThrow();
    await expect(refreshTokens(CLIENT, "ghr_old", { fetch: hang, timeoutMs: 50 }, NOW)).rejects.toThrow();
  });

  it("stops at a name GitHub calls invalid", async () => {
    const invalid = () =>
      Response.json(
        {
          message: "Repository creation failed.",
          errors: [{ resource: "Repository", code: "custom", field: "name", message: "name is invalid" }],
        },
        { status: 422 },
      );
    const org = { id: 7, login: "acme", type: "Organization" as const, selected: false };
    const gh = fakeGithub({ "POST https://api.github.com/orgs/acme/repos": invalid });
    await expect(createPrivateRepository("ghu_x", org, "pizza-plaza", { fetch: gh.fetch })).rejects.toBeInstanceOf(
      GithubApiError,
    );
    expect(gh.requests).toHaveLength(1);
  });
});
