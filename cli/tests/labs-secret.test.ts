import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setEnvironmentSecret } from "../src/labs/environment-secret.js";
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

  it("never puts the value in a log or a URL", async () => {
    await boot();
    labsSecret.mockRejectedValueOnce(new Error('The secret "K" of environment "prod" was not set: Vetra Labs refused it.'));
    const res = await post({ environment: "prod", secret: "K", value: VALUE });
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain(VALUE);
    expect(JSON.stringify(log.error.mock.calls)).not.toContain(VALUE);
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
