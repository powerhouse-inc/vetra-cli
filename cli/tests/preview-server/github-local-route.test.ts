import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GithubLocalError } from "../../src/github-local/local-github.js";
import { startPreviewServer } from "../../src/preview-server/server.js";
import { makeWorkdir } from "../spec/_fixtures.js";

const connected = { kind: "connected", login: "octocat", suggestedName: "pizza-plaza" };

function fakeGithub() {
  return {
    state: vi.fn(async () => connected),
    connect: vi.fn(async () => ({ kind: "waiting", userCode: "ABCD-1234", verificationUri: "https://github.com/login/device", expiresAt: "x" })),
    cancel: vi.fn(async () => ({ kind: "not-connected" })),
    disconnect: vi.fn(async () => ({ kind: "not-connected" })),
    accounts: vi.fn(async () => ({ installations: [], installUrl: "https://github.com/apps/vetra-studio/installations/new" })),
    createRepository: vi.fn(async () => connected),
    adoptOrigin: vi.fn(async () => connected),
    push: vi.fn(async () => ({ ok: true, sha: "3f2a9c1" })),
  };
}

describe("the local GitHub routes", () => {
  let cleanup: () => void;
  let server: Awaited<ReturnType<typeof startPreviewServer>>;
  let github: ReturnType<typeof fakeGithub>;

  async function boot(cloud: boolean) {
    const made = makeWorkdir();
    cleanup = made.cleanup;
    github = fakeGithub();
    server = await startPreviewServer({
      services: { list: () => [] } as never,
      subscribe: () => {},
      workdir: made.workdir,
      renownUrl: "http://renown.invalid",
      port: 0,
      versions: { vetraCli: "test", ph: "test" },
      authorizeRequest: async () => ({ ok: true }) as never,
      cloud,
      github: github as never,
    });
  }
  afterEach(async () => {
    await server.stop();
    cleanup();
  });
  const call = async (method: string, path: string) => {
    const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method });
    return { status: res.status, body: (await res.json()) as unknown };
  };

  describe("in a local Studio", () => {
    beforeEach(() => boot(false));

    it("answers each route from the local connection", async () => {
      expect(await call("GET", "/github")).toEqual({ status: 200, body: connected });
      expect((await call("POST", "/github/connect")).body).toMatchObject({ kind: "waiting", userCode: "ABCD-1234" });
      expect((await call("POST", "/github/cancel")).body).toEqual({ kind: "not-connected" });
      expect((await call("POST", "/github/disconnect")).body).toEqual({ kind: "not-connected" });
      expect((await call("GET", "/github/accounts")).body).toMatchObject({ installations: [] });
      await call("POST", "/github/repository?owner=acme");
      expect(github.createRepository).toHaveBeenCalledWith("acme");
      await call("POST", "/github/repository?use=origin");
      expect(github.adoptOrigin).toHaveBeenCalledTimes(1);
      expect(await call("POST", "/github/push")).toEqual({ status: 200, body: { ok: true, sha: "3f2a9c1" } });
    });

    it("answers a refusal said in plain words with 409", async () => {
      github.createRepository.mockRejectedValueOnce(new GithubLocalError("Connect GitHub first."));
      expect(await call("POST", "/github/repository?owner=acme")).toEqual({
        status: 409,
        body: { error: "Connect GitHub first." },
      });
    });

    it("refuses a repository request naming neither an owner nor origin", async () => {
      expect(await call("POST", "/github/repository")).toEqual({
        status: 400,
        body: { error: "Name an owner (?owner=) or use the project's origin (?use=origin)." },
      });
    });
  });

  describe("in a hosted Studio", () => {
    beforeEach(() => boot(true));

    it("says a hosted Studio connects through Vetra Cloud", async () => {
      expect(await call("GET", "/github")).toEqual({ status: 200, body: { kind: "unavailable", reason: "hosted" } });
      expect(await call("POST", "/github/connect")).toEqual({
        status: 409,
        body: { error: "A hosted Studio connects GitHub through Vetra Cloud." },
      });
      expect(github.state).not.toHaveBeenCalled();
      expect(github.connect).not.toHaveBeenCalled();
    });
  });
});
