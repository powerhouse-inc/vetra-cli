import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LabsLookup } from "../../src/labs/find-labs.js";
import { makeWorkdir } from "../spec/_fixtures.js";

const ACME = "https://renown.acme.example";
const seen: string[] = [];

vi.doMock("../../src/auth/renown.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/auth/renown.js")>();
  return {
    ...actual,
    startAuth: vi.fn((_workdir: string, renownUrl: string) => {
      seen.push(renownUrl);
      return Promise.resolve({ authenticated: false });
    }),
  };
});
const { startPreviewServer } = await import("../../src/preview-server/server.js");

describe("the preview server's Labs", () => {
  let server: Awaited<ReturnType<typeof startPreviewServer>>;
  let cleanup: () => void;
  const found: LabsLookup = { kind: "found", renownUrl: ACME, labs: "https://acme.example", appDid: "did:key:l" };

  beforeEach(async () => {
    delete process.env.ADMINS;
    seen.length = 0;
    let workdir: string;
    ({ workdir, cleanup } = makeWorkdir());
    server = await startPreviewServer({
      services: { list: () => [], start: vi.fn(), stop: vi.fn(async () => {}) } as never,
      subscribe: () => {},
      workdir,
      renownUrl: "https://www.renown.id",
      agentRenownUrl: ACME,
      getLabs: () => Promise.resolve(found),
      port: 0,
      versions: { vetraCli: "test", ph: "test" },
    });
  });
  afterEach(async () => {
    await server.stop();
    cleanup();
  });

  const call = (method: string, path: string) => fetch(`http://127.0.0.1:${server.port}${path}`, { method });

  it("answers what the project's Renown announces", async () => {
    const res = await call("GET", "/labs");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(found);
  });

  it("authorizes the agent at the project's Renown, not vetra.io's", async () => {
    await call("POST", "/auth/start");
    expect(seen).toEqual([ACME]);
  });
});
