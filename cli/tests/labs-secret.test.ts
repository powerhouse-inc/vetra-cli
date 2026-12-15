import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession } from "@powerhousedao/shared/clis/sessions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appKeyPath } from "../src/labs/app-identity.js";
import { setEnvironmentSecret, setSecretAsLogin } from "../src/labs/environment-secret.js";
import type { LabsLookup } from "../src/labs/find-labs.js";
import { makeWorkdir } from "./spec/_fixtures.js";

const { startPreviewServer } = await import("../src/preview-server/server.js");

const VALUE = "s3cr3t-value-XYZ";

describe("POST /labs/secret", () => {
  let server: Awaited<ReturnType<typeof startPreviewServer>>;
  let cleanup: () => void;
  let labsSecret: ReturnType<typeof vi.fn>;
  const log = { info: vi.fn(), error: vi.fn(), debug: vi.fn() };

  async function boot(o: { owner?: boolean; cloud?: boolean } = {}) {
    let workdir: string;
    ({ workdir, cleanup } = makeWorkdir());
    labsSecret = vi.fn(async () => {});
    server = await startPreviewServer({
      services: { list: () => [], start: vi.fn(), stop: vi.fn(async () => {}) } as never,
      subscribe: () => {},
      workdir,
      renownUrl: "https://www.renown.id",
      port: 0,
      versions: { vetraCli: "test", ph: "test" },
      authorizeRequest: async () =>
        ((o.owner ?? true) ? { ok: true } : { ok: false, status: 401, error: "unauthorized" }) as never,
      cloud: o.cloud ?? false,
      labsSecret: labsSecret as never,
      log,
    });
  }
  afterEach(async () => {
    await server.stop();
    cleanup();
    vi.clearAllMocks();
  });
  beforeEach(() => {
    delete process.env.ADMINS;
  });

  const allLogs = () => [log.info.mock.calls, log.error.mock.calls, log.debug.mock.calls];

  const post = (body: unknown) =>
    fetch(`http://127.0.0.1:${server.port}/labs/secret`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  it("hands the owner's secret to Labs and answers 204", async () => {
    await boot();
    const res = await post({ environment: "prod", secret: "DB_URL", value: VALUE });
    expect(res.status).toBe(204);
    expect(labsSecret).toHaveBeenCalledWith({ environment: "prod", secret: "DB_URL", value: VALUE });
  });

  it("is owner-only", async () => {
    await boot({ owner: false });
    expect((await post({ environment: "prod", secret: "K", value: VALUE })).status).toBe(401);
    expect(labsSecret).not.toHaveBeenCalled();
  });

  it("answers 409 in a hosted Studio", async () => {
    await boot({ cloud: true });
    expect((await post({ environment: "prod", secret: "K", value: VALUE })).status).toBe(409);
    expect(labsSecret).not.toHaveBeenCalled();
  });

  it("refuses a body over 64 KiB", async () => {
    await boot();
    const res = await post({ environment: "prod", secret: "K", value: "x".repeat(64 * 1024) });
    expect(res.status).toBe(413);
    expect(labsSecret).not.toHaveBeenCalled();
  });

  it("refuses a body that is not the three strings", async () => {
    await boot();
    expect((await post("not json")).status).toBe(400);
    expect((await post({ environment: "prod", secret: "K" })).status).toBe(400);
  });

  it("answers a fixed message when a lower layer throws the value", async () => {
    await boot();
    labsSecret.mockRejectedValueOnce(new Error(`boom ${VALUE}`));
    const res = await post({ environment: "prod", secret: "K", value: VALUE });
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain(VALUE);
    expect(JSON.stringify(allLogs())).not.toContain(VALUE);
  });
});

describe("setEnvironmentSecret", () => {
  it("forwards a secret to Labs' setSecret with the login bearer", async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ data: { setSecret: { name: "prod" } } })));
    await setEnvironmentSecret({
      labsUrl: "https://labs.acme.example/graphql",
      bearer: "tok",
      environment: "prod",
      secret: "DB_URL",
      value: VALUE,
      fetch: fetchSpy as never,
    });
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://labs.acme.example/graphql");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    const body = JSON.parse(init.body as string) as { query: string; variables: Record<string, string> };
    expect(body.query).toContain("setSecret");
    expect(body.variables).toEqual({ name: "prod", key: "DB_URL", value: VALUE });
  });

  it("never puts the value in a URL or an error", async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ errors: [{ message: `bad ${VALUE}` }] }), { status: 200 }));
    const error = await setEnvironmentSecret({
      labsUrl: "https://labs.acme.example/graphql",
      bearer: "tok",
      environment: "prod",
      secret: "DB_URL",
      value: VALUE,
      fetch: fetchSpy as never,
    }).catch((e: Error) => e);
    expect((error as Error).message).toContain('"DB_URL"');
    expect((error as Error).message).not.toContain(VALUE);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain(VALUE);
    expect(init.body as string).toContain(VALUE);
  });
});

const RENOWN = "https://renown.acme.example";
const LABS = "https://labs.acme.example";
const OWNER = "0x00000000000000000000000000000000000000aa";
const found: LabsLookup = { kind: "found", renownUrl: RENOWN, labs: LABS, appDid: "did:key:labs" };

describe("a secret through the real login path", () => {
  let root: string;
  let project: string;
  beforeEach(() => {
    delete process.env.ADMINS;
    root = mkdtempSync(join(tmpdir(), "vetra-labs-secret-"));
    project = join(root, "project");
    mkdirSync(join(project, ".ph"), { recursive: true });
    vi.stubEnv("PH_IDENTITY_HOME", join(root, "identities"));
    vi.stubEnv("PH_USER_DATA_DIR", undefined);
    vi.stubEnv("PH_IDENTITY_KEY", undefined);
    vi.stubEnv("PH_CONNECT_RENOWN_URL", undefined);
    const app = newSession("app");
    writeFileSync(appKeyPath(project), JSON.stringify({ did: app.did, keyPair: app.key }));
    writeFileSync(
      join(project, "powerhouse.config.json"),
      JSON.stringify({ auth: { admins: [], renown: { url: RENOWN } }, app: { did: app.did } }),
    );
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "@acme/shop", version: "1.0.0" }));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function logIn(): void {
    const dir = join(process.env.PH_IDENTITY_HOME!, "renown", "renown.acme.example");
    mkdirSync(dir, { recursive: true });
    const key = newSession("unused");
    writeFileSync(join(dir, ".keypair.json"), JSON.stringify({ keyPair: key.key }));
    const now = Date.now();
    writeFileSync(
      join(dir, ".renown.json"),
      JSON.stringify({
        renownUrl: RENOWN,
        version: 2,
        user: {
          address: OWNER,
          chainId: 1,
          credential: {
            id: `urn:uuid:${OWNER}`,
            issuer: { id: `did:pkh:eip155:1:${OWNER}`, ethereumAddress: OWNER },
            credentialSubject: { id: key.did, app: "ph" },
            issuanceDate: new Date(now - 1000).toISOString(),
            expirationDate: new Date(now + 86_400_000).toISOString(),
            proof: { proofValue: "0x00" },
          },
        },
      }),
    );
  }

  it("posts to Labs' /graphql with the login's bearer for Labs", async () => {
    logIn();
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ data: { setSecret: { name: "prod" } } })));
    const bearer = vi.fn(async (aud: string) => `bearer-for:${aud}`);
    await setSecretAsLogin(
      project,
      { environment: "prod", secret: "K", value: VALUE },
      { labs: async () => found, cloud: false, bearer, fetch: fetchSpy as never },
    );
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(new URL("/graphql", LABS).toString());
    expect(bearer).toHaveBeenCalledWith("labs.acme.example");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer bearer-for:labs.acme.example");
  });

  it("asks nothing of Labs without a login, and the words hold no value", async () => {
    const fetchSpy = vi.fn();
    const error = await setSecretAsLogin(
      project,
      { environment: "prod", secret: "K", value: VALUE },
      { labs: async () => found, cloud: false, bearer: async () => "t", fetch: fetchSpy as never },
    ).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(VALUE);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("never puts the value in a log, a URL, or a response (route to Labs, network stubbed)", async () => {
    logIn();
    const requests: { url: string; body: string }[] = [];
    const labsFetch = vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url: String(url), body: String(init?.body ?? "") });
      return new Response(JSON.stringify({ errors: [{ message: `invalid value ${VALUE}` }] }), { status: 200 });
    });
    const log = { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() };
    const server = await startPreviewServer({
      services: { list: () => [], start: vi.fn(), stop: vi.fn(async () => {}) } as never,
      subscribe: () => {},
      workdir: project,
      renownUrl: "https://www.renown.id",
      port: 0,
      versions: { vetraCli: "test", ph: "test" },
      authorizeRequest: async () => ({ ok: true }) as never,
      cloud: false,
      labsSecret: (input) =>
        setSecretAsLogin(project, input, {
          labs: async () => found,
          cloud: false,
          bearer: async (aud) => `bearer-for:${aud}`,
          fetch: labsFetch as never,
        }),
      log,
    });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/labs/secret`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ environment: "prod", secret: "K", value: VALUE }),
      });
      expect(res.status).toBe(502);
      expect(res.statusText).not.toContain(VALUE);
      const text = await res.text();
      expect((JSON.parse(text) as { error: string }).error).toContain('secret "K" of environment "prod"');
      expect(text).not.toContain(VALUE);
      expect(requests).toHaveLength(1);
      expect(requests[0].url).not.toContain(VALUE);
      expect(requests[0].body).toContain(VALUE);
      expect(JSON.stringify(Object.values(log).map((l) => l.mock.calls))).not.toContain(VALUE);
    } finally {
      await server.stop();
    }
  });
});
