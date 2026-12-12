/**
 * Studio connects its drive to Vetra Labs (`labs/connect-drive.ts`,
 * `labs/labs-drive.ts`) against a fake Renown, a fake Labs and a fake Studio
 * switchboard: the whole way to `live`; the approval first, then the
 * publish; dead letters; nothing asked without a login.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession } from "@powerhousedao/shared/clis/sessions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appKeyPath } from "../../src/labs/app-identity.js";
import { connectLabsDrive, type ConnectDriveDeps } from "../../src/labs/connect-drive.js";
import type { LabsLookup } from "../../src/labs/find-labs.js";
import { LabsDriveConnection } from "../../src/labs/labs-drive.js";
import {
  bearerFor,
  discover,
  fakeFetch,
  fakeRenown,
  Refusal,
  RENOWN,
  RENOWN_API,
  type Call,
} from "./fake-services.js";

const OWNER = "0x00000000000000000000000000000000000000aa";
const LABS = "https://labs.acme.example";
const LABS_API = `${LABS}/graphql`;
const SWITCHBOARD = "http://127.0.0.1:8091/graphql";
const REACTOR_API = "http://127.0.0.1:8091/graphql/r";
const INSPECTION_API = "http://127.0.0.1:8091/graphql/inspection";
const DRIVE_ID = "studio-drive-1";
const DRIVE_URL = `${LABS}/d/${DRIVE_ID}`;
const APPROVAL_URL = "https://renown.acme.example/console?session=s1&app=sync";

let root: string;
let project: string;
let appDid: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vetra-connect-drive-"));
  project = join(root, "project");
  mkdirSync(join(project, ".ph"), { recursive: true });
  vi.stubEnv("PH_IDENTITY_HOME", join(root, "identities"));
  vi.stubEnv("PH_IDENTITY_KEY", undefined);
  vi.stubEnv("PH_CONNECT_RENOWN_URL", undefined);
  const key = newSession("app");
  appDid = key.did;
  writeFileSync(appKeyPath(project), JSON.stringify({ did: key.did, keyPair: key.key }));
  writeFileSync(
    join(project, "powerhouse.config.json"),
    JSON.stringify({ auth: { admins: [], renown: { url: RENOWN } }, app: { did: key.did } }),
  );
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "@acme/shop", version: "1.0.0" }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** A `ph login` at the company Renown, as its files hold it. */
function logIn(address = OWNER) {
  const dir = join(process.env.PH_IDENTITY_HOME!, "renown", "renown.acme.example");
  mkdirSync(dir, { recursive: true });
  const key = newSession("unused");
  writeFileSync(join(dir, ".keypair.json"), JSON.stringify({ keyPair: key.key }));
  writeFileSync(
    join(dir, ".renown.json"),
    JSON.stringify({
      renownUrl: RENOWN,
      version: 2,
      user: {
        address,
        chainId: 1,
        credential: { id: `urn:uuid:${address}`, expirationDate: new Date(Date.now() + 86_400_000).toISOString() },
      },
    }),
  );
}

const found: LabsLookup = { kind: "found", renownUrl: RENOWN, labs: LABS, appDid: "did:key:labs" };

type Remote = { name: string; url: string; state: string; lastSyncedAtUtcMs: string | null; error: string | null; deadLetters: number };

/** The three services, and what the Studio switchboard holds. */
function services() {
  const renown = fakeRenown({ caller: OWNER });
  const calls: Call[] = [];
  const sync = { status: "none", approvalUrl: null as string | null, code: null as string | null };
  const remote: Remote = {
    name: `remote-drive-${DRIVE_ID}`,
    url: `${LABS}/graphql/r`,
    state: "live",
    lastSyncedAtUtcMs: "1765540000000",
    error: null,
    deadLetters: 0,
  };
  const session = () => ({ ...sync, label: "sync", appDid, address: null, expirationDate: null, host: null });
  const published: string[] = [];
  const fetch = fakeFetch(
    {
      [RENOWN_API]: renown.routes,
      [LABS_API]: {
        RegisterApp: () => ({ registerApp: true }),
        EnsurePackageDrive: ({ driveId }) => ({
          ensurePackageDrive: { appDid, driveId, slug: "acme-shop", url: `${LABS}/d/${String(driveId)}`, admitted: true },
        }),
      },
      [REACTOR_API]: {
        SyncSessionStatus: () => ({ syncSessionStatus: session() }),
        SyncSessionApproval: () => {
          sync.status = "pending";
          sync.approvalUrl = APPROVAL_URL;
          sync.code = "s1";
          return { syncSessionApproval: session() };
        },
        PublishDrive: ({ url }) => {
          published.push(String(url));
          return { publishDrive: remote };
        },
        Remotes: () => ({ remotes: published.length ? [remote] : [] }),
      },
      [INSPECTION_API]: {
        DeadLetters: ({ name }) => ({
          inspection: {
            remotes: [{ remoteName: name, mailboxDepths: { deadLetter: remote.deadLetters } }],
            deadLetters: {
              remoteName: name,
              results: [{ id: "dl1", documentId: "doc-1", errorType: "FORBIDDEN", errorMessage: "not allowed", operationCount: 1 }],
              nextCursor: null,
            },
          },
        }),
      },
    },
    calls,
  );
  const recorded: string[] = [];
  const deps: ConnectDriveDeps = {
    cloud: false,
    fetch,
    labs: () => Promise.resolve(found),
    bearer: bearerFor,
    studio: () => Promise.resolve({ driveId: DRIVE_ID, switchboardUrl: SWITCHBOARD }),
    recordAppDid: async (did) => {
      recorded.push(did);
    },
    registration: { discover },
  };
  return { renown, calls, sync, remote, published, recorded, deps };
}

const opsAt = (calls: Call[], url: string) => calls.filter((c) => c.url === url).map((c) => c.op);

describe("connecting the Studio drive to Vetra Labs", () => {
  it("goes the whole way to live: app at Renown, drive at Labs, approval, then the publish", async () => {
    logIn();
    const s = services();
    s.sync.status = "approved";
    const state = await connectLabsDrive(project, s.deps);
    expect(state).toEqual({
      state: "live",
      driveId: DRIVE_ID,
      url: DRIVE_URL,
      remoteName: `remote-drive-${DRIVE_ID}`,
      lastSyncedAt: new Date(1765540000000).toISOString(),
    });
    expect(opsAt(s.calls, RENOWN_API)).toEqual(["App", "AppRegistrationChallenge", "RegisterApp"]);
    expect(opsAt(s.calls, LABS_API)).toEqual(["RegisterApp", "EnsurePackageDrive"]);
    expect(opsAt(s.calls, REACTOR_API)).toEqual(["SyncSessionStatus", "PublishDrive"]);

    const labs = s.calls.filter((c) => c.url === LABS_API);
    expect(labs[0].variables).toEqual({ appDid, package: "@acme/shop", project: "acme-shop", repository: null });
    expect(labs[1].variables).toEqual({ appDid, driveId: DRIVE_ID });
    expect(s.published).toEqual([DRIVE_URL]);
    // Each service gets the login's bearer naming it.
    expect(new Set(labs.map((c) => c.bearer))).toEqual(new Set(["bearer-for:labs.acme.example"]));
    expect(new Set(s.calls.filter((c) => c.url === REACTOR_API).map((c) => c.bearer))).toEqual(
      new Set(["bearer-for:127.0.0.1:8091"]),
    );
    expect(s.recorded).toEqual([appDid]);
  });

  it("asks for the sync approval before it publishes, and names the link and code", async () => {
    logIn();
    const s = services();
    const state = await connectLabsDrive(project, { ...s.deps, now: () => Date.UTC(2026, 11, 12, 18) });
    expect(state).toEqual({
      state: "approval-pending",
      link: APPROVAL_URL,
      code: "s1",
      expiresAt: new Date(Date.UTC(2026, 11, 12, 18, 30)).toISOString(),
      driveId: DRIVE_ID,
      url: DRIVE_URL,
    });
    expect(opsAt(s.calls, REACTOR_API)).toEqual(["SyncSessionStatus", "SyncSessionApproval"]);
    expect(s.calls.find((c) => c.op === "SyncSessionApproval")?.variables).toEqual({ host: LABS, days: 30 });
    expect(s.published).toEqual([]);

    // Asked again while it waits: the same link, no second approval.
    expect(await connectLabsDrive(project, s.deps)).toMatchObject({ state: "approval-pending", link: APPROVAL_URL });
    expect(opsAt(s.calls, REACTOR_API).filter((op) => op === "SyncSessionApproval")).toHaveLength(1);
  });

  it("shows the dead letters of the drive's sync, with their count", async () => {
    logIn();
    const s = services();
    s.sync.status = "approved";
    s.remote.deadLetters = 2;
    expect(await connectLabsDrive(project, s.deps)).toMatchObject({
      state: "dead-letters",
      count: 2,
      letters: [{ documentId: "doc-1", errorType: "FORBIDDEN", errorMessage: "not allowed" }],
    });
    expect(opsAt(s.calls, INSPECTION_API)).toEqual(["DeadLetters"]);
    expect(s.calls.find((c) => c.op === "DeadLetters")?.variables).toEqual({ name: `remote-drive-${DRIVE_ID}` });
  });

  it("says when Labs refuses the sync", async () => {
    logIn();
    const s = services();
    s.sync.status = "approved";
    s.remote.state = "refused";
    s.remote.error = "403 Forbidden";
    expect(await connectLabsDrive(project, s.deps)).toMatchObject({
      state: "error",
      message: "Vetra Labs refused the sync: 403 Forbidden",
      driveId: DRIVE_ID,
    });
  });

  it("asks for ph login when there is none, and calls nothing", async () => {
    const s = services();
    expect(await connectLabsDrive(project, s.deps)).toEqual({
      state: "not-signed-in",
      renownUrl: RENOWN,
      message: "Sign in with `ph login --renown-url https://renown.acme.example` to connect.",
    });
    expect(s.calls).toEqual([]);
  });

  it("does nothing without a Labs, or in a hosted Studio", async () => {
    logIn();
    const s = services();
    expect(
      await connectLabsDrive(project, { ...s.deps, labs: () => Promise.resolve({ kind: "none", reason: "no-labs", renownUrl: RENOWN }) }),
    ).toEqual({ state: "no-labs" });
    expect(await connectLabsDrive(project, { ...s.deps, cloud: true })).toEqual({ state: "no-labs" });
    expect(s.calls).toEqual([]);
  });

  it("says in Labs' words when Labs refuses the app", async () => {
    logIn();
    const s = services();
    const refusing = fakeFetch(
      {
        [RENOWN_API]: s.renown.routes,
        [LABS_API]: {
          RegisterApp: () => {
            throw new Refusal("Not allowed: BUILDER or ADMIN only", "FORBIDDEN");
          },
        },
      },
      s.calls,
    );
    expect(await connectLabsDrive(project, { ...s.deps, fetch: refusing })).toEqual({
      state: "error",
      message: "Not allowed: BUILDER or ADMIN only",
    });
  });
});

describe("the run's connection", () => {
  it("publishes once the approval is given, then reads the remote while the tab asks", async () => {
    logIn();
    const s = services();
    let now = 1_000_000;
    const connection = new LabsDriveConnection(project, { ...s.deps, now: () => now });

    await connection.tick();
    expect(connection.state()).toMatchObject({ state: "approval-pending", link: APPROVAL_URL });

    // Not yet given: still waiting, and asked no sooner than 2.5 s apart.
    now += 1000;
    await connection.tick();
    now += 2500;
    await connection.tick();
    expect(connection.latest.state).toBe("approval-pending");
    expect(opsAt(s.calls, REACTOR_API).filter((op) => op === "SyncSessionStatus")).toHaveLength(2);

    s.sync.status = "approved";
    now += 2500;
    await connection.tick();
    expect(connection.state()).toMatchObject({ state: "live", driveId: DRIVE_ID });
    expect(s.published).toEqual([DRIVE_URL]);

    // The tab asked just now: the remote is read again after 10 s.
    s.remote.deadLetters = 1;
    now += 5000;
    await connection.tick();
    expect(connection.latest.state).toBe("live");
    now += 5000;
    await connection.tick();
    expect(connection.latest).toMatchObject({ state: "dead-letters", count: 1 });

    // With no tab asking, nothing is read.
    const before = s.calls.length;
    now += 60_000;
    await connection.tick();
    expect(s.calls.length).toBe(before);
  });

  it("waits for a login, then connects; a new login connects again", async () => {
    const s = services();
    s.sync.status = "approved";
    const connection = new LabsDriveConnection(project, s.deps);
    await connection.tick();
    expect(connection.state()).toMatchObject({ state: "not-signed-in" });
    expect(s.calls).toEqual([]);

    logIn();
    await connection.tick();
    expect(connection.latest.state).toBe("live");
    const runs = () => opsAt(s.calls, LABS_API).filter((op) => op === "EnsurePackageDrive").length;
    expect(runs()).toBe(1);

    await connection.tick();
    expect(runs()).toBe(1);
    logIn("0x00000000000000000000000000000000000000cc");
    await connection.tick();
    expect(runs()).toBe(2);
  });

  it("connects now on request, and does not start a second run while one runs", async () => {
    logIn();
    const s = services();
    s.sync.status = "approved";
    const connection = new LabsDriveConnection(project, s.deps);
    const [a, b] = await Promise.all([connection.connect(), connection.connect()]);
    expect(a).toBe(b);
    expect(a.state).toBe("live");
    expect(opsAt(s.calls, LABS_API).filter((op) => op === "EnsurePackageDrive")).toHaveLength(1);
  });
});
