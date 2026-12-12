import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as RenownModule from "../../src/auth/renown.js";
import type { LabsDriveState } from "../../src/labs/connect-drive.js";
import type { LabsLookup } from "../../src/labs/find-labs.js";
import { makeWorkdir } from "../spec/_fixtures.js";

const ACME = "https://renown.acme.example";
const seen: string[] = [];

vi.doMock("../../src/auth/renown.js", async (importOriginal) => {
  const actual = await importOriginal<typeof RenownModule>();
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

  it("answers what the project's Renown announces, and no drive without a connection", async () => {
    const res = await call("GET", "/labs");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...found, drive: { state: "no-labs" } });
  });

  it("refuses to connect a Studio without the connection", async () => {
    const res = await call("POST", "/labs/connect");
    expect(res.status).toBe(409);
  });

  it("authorizes the agent at the project's Renown, not vetra.io's", async () => {
    await call("POST", "/auth/start");
    expect(seen).toEqual([ACME]);
  });
});

describe("the preview server's Labs drive", () => {
  const found: LabsLookup = { kind: "found", renownUrl: ACME, labs: "https://acme.example", appDid: "did:key:l" };
  const live: LabsDriveState = {
    state: "live",
    driveId: "d1",
    url: "https://acme.example/d/d1",
  };
  let server: Awaited<ReturnType<typeof startPreviewServer>>;
  let cleanup: () => void;
  let labsDrive: { state: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn> };

  async function boot(o: { owner: boolean; cloud?: boolean }) {
    let workdir: string;
    ({ workdir, cleanup } = makeWorkdir());
    labsDrive = {
      state: vi.fn(() => ({ state: "approval-pending", link: "https://renown.acme.example/console", driveId: "d1", url: "https://acme.example/d/d1" })),
      connect: vi.fn(async () => live),
    };
    server = await startPreviewServer({
      services: { list: () => [], start: vi.fn(), stop: vi.fn(async () => {}) } as never,
      subscribe: () => {},
      workdir,
      renownUrl: "https://www.renown.id",
      getLabs: () => Promise.resolve(found),
      port: 0,
      versions: { vetraCli: "test", ph: "test" },
      authorizeRequest: async () => (o.owner ? { ok: true } : { ok: false, status: 401, error: "unauthorized" }) as never,
      cloud: o.cloud ?? false,
      labsDrive: labsDrive as never,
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

  it("adds where the drive's connection stands to the lookup", async () => {
    await boot({ owner: true });
    expect(await call("GET", "/labs")).toEqual({
      status: 200,
      body: {
        ...found,
        drive: { state: "approval-pending", link: "https://renown.acme.example/console", driveId: "d1", url: "https://acme.example/d/d1" },
      },
    });
  });

  it("connects now for the owner, and answers where it ends", async () => {
    await boot({ owner: true });
    expect(await call("POST", "/labs/connect")).toEqual({ status: 200, body: live });
    expect(labsDrive.connect).toHaveBeenCalledTimes(1);
  });

  it("lets nobody but the owner read it or connect", async () => {
    await boot({ owner: false });
    expect((await call("GET", "/labs")).status).toBe(401);
    expect((await call("POST", "/labs/connect")).status).toBe(401);
    expect(labsDrive.state).not.toHaveBeenCalled();
    expect(labsDrive.connect).not.toHaveBeenCalled();
  });

  it("never connects a hosted Studio", async () => {
    await boot({ owner: true, cloud: true });
    expect((await call("GET", "/labs")).body).toMatchObject({ drive: { state: "no-labs" } });
    expect((await call("POST", "/labs/connect")).status).toBe(409);
    expect(labsDrive.connect).not.toHaveBeenCalled();
  });
});
