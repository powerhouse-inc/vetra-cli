/**
 * Studio connects its drive to Vetra Labs (`labs/connect-drive.ts`,
 * `labs/labs-drive.ts`) against a fake Renown, a fake Labs and a fake Studio
 * switchboard: the whole way to `live`; the approval first, then the
 * publish; the approval asked again once it ended; dead letters; older
 * services and refusals in plain words; nothing asked without a login.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession } from "@powerhousedao/shared/clis/sessions";
import { carriedCredentialOf, verifyAuthBearerToken } from "@renown/sdk/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appKeyPath } from "../../src/labs/app-identity.js";
import {
  ANOTHER_DRIVE,
  connectLabsDrive,
  LABS_REFUSED_SYNC,
  loginPredates,
  OLDER_SYNC,
  OWNED_ELSEWHERE,
  type ConnectDriveDeps,
} from "../../src/labs/connect-drive.js";
import type { LabsLookup } from "../../src/labs/find-labs.js";
import { LabsDriveConnection, LOOKUP_RECHECK_MS, LOOKUP_RETRY_MS } from "../../src/labs/labs-drive.js";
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
  vi.stubEnv("PH_USER_DATA_DIR", undefined);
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

/** A `ph login` at the company Renown, as its files hold it: its key, and the `ph` credential its wallet signed. */
function logIn(address = OWNER): string {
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
        address,
        chainId: 1,
        credential: {
          id: `urn:uuid:${address}`,
          issuer: { id: `did:pkh:eip155:1:${address}`, ethereumAddress: address },
          credentialSubject: { id: key.did, app: "ph" },
          issuanceDate: new Date(now - 1000).toISOString(),
          expirationDate: new Date(now + 86_400_000).toISOString(),
          proof: { proofValue: "0x00" },
        },
      },
    }),
  );
  return key.did;
}

const found: LabsLookup = { kind: "found", renownUrl: RENOWN, labs: LABS, appDid: "did:key:labs" };

type Remote = { name: string; url: string; state: string; lastSyncedAtUtcMs: string | null; error: string | null; deadLetters: number };
type Routes = Record<string, Record<string, (variables: Record<string, unknown>) => unknown>>;

/** The three services, and what the Studio switchboard holds. Routes may be replaced per test. */
function services(o: { owner?: Record<string, string> } = {}) {
  const renown = fakeRenown({ caller: OWNER, ...(o.owner ? { owner: o.owner } : {}) });
  const calls: Call[] = [];
  const sync = {
    status: "none",
    approvalUrl: null as string | null,
    code: null as string | null,
    expirationDate: null as string | null,
    reason: null as string | null,
    renewal: null as string | null,
  };
  const remote: Remote = {
    name: `remote-drive-${DRIVE_ID}`,
    url: `${LABS}/graphql/r`,
    state: "live",
    lastSyncedAtUtcMs: "1765540000000",
    error: null,
    deadLetters: 0,
  };
  const session = () => ({ ...sync, label: "sync", appDid, address: null, host: null });
  const published: string[] = [];
  const routes: Routes = {
    [RENOWN_API]: { ...renown.routes },
    [LABS_API]: {
      RegisterApp: () => ({ registerApp: true }),
      EnsurePackageDrive: ({ driveId }) => ({
        ensurePackageDrive: { appDid, driveId, slug: "acme-shop", url: `${LABS}/d/${String(driveId)}`, admitted: true },
      }),
    },
    [REACTOR_API]: {
      SyncSessionStatus: () => ({ syncSessionStatus: session() }),
      SyncSessionApproval: () => {
        Object.assign(sync, { status: "pending", approvalUrl: APPROVAL_URL, code: "s1", reason: null });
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
  };
  const recorded: string[] = [];
  const deps: ConnectDriveDeps = {
    cloud: false,
    fetch: fakeFetch(routes, calls),
    labs: () => Promise.resolve(found),
    refreshLabs: () => Promise.resolve(found),
    bearer: bearerFor,
    studio: () => Promise.resolve({ driveId: DRIVE_ID, switchboardUrl: SWITCHBOARD }),
    recordAppDid: async (did) => {
      recorded.push(did);
    },
    registration: { discover },
  };
  return { renown, calls, routes, sync, remote, published, recorded, deps };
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

  it("sends the login's own bearer, carrying its ph credential, named for each service", async () => {
    const loginKey = logIn();
    const s = services();
    s.sync.status = "approved";
    expect((await connectLabsDrive(project, { ...s.deps, bearer: undefined })).state).toBe("live");
    const audiences: [string, string][] = [
      [RENOWN_API, "renown-api.acme.example"],
      [LABS_API, "labs.acme.example"],
      [REACTOR_API, "127.0.0.1:8091"],
    ];
    for (const [url, aud] of audiences) {
      const sent = s.calls.filter((c) => c.url === url);
      expect(sent.length).toBeGreaterThan(0);
      for (const call of sent) {
        const verified = await verifyAuthBearerToken(call.bearer ?? "", { audience: aud });
        expect(verified && verified.payload.aud).toBe(aud);
        expect(verified && verified.issuer).toBe(loginKey);
        const carried = verified ? carriedCredentialOf(verified) : undefined;
        expect(carried?.id).toBe(`urn:uuid:${OWNER}`);
        expect(carried?.credentialSubject).toMatchObject({ id: loginKey, app: "ph" });
      }
    }
  });

  it("asks for the sync approval before it publishes, and names the link and code", async () => {
    logIn();
    const s = services();
    const state = await connectLabsDrive(project, s.deps);
    expect(state).toEqual({
      state: "approval-pending",
      link: APPROVAL_URL,
      code: "s1",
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

  it("keeps why Renown's answer to a waiting link was not kept, under that link", async () => {
    logIn();
    const s = services();
    const reason = 'The console returned a credential labelled "renown-app"; the sync needs one labelled "sync".';
    Object.assign(s.sync, { status: "pending", approvalUrl: APPROVAL_URL, code: "s1", reason });
    expect(await connectLabsDrive(project, s.deps)).toEqual({
      state: "approval-pending",
      link: APPROVAL_URL,
      code: "s1",
      detail: reason,
      driveId: DRIVE_ID,
      url: DRIVE_URL,
    });
    expect(opsAt(s.calls, REACTOR_API)).toEqual(["SyncSessionStatus"]);
  });

  it("says when Renown's console cannot renew the approval yet, and when it ends", async () => {
    logIn();
    const s = services();
    Object.assign(s.sync, {
      status: "approved",
      renewal: "console-cannot-renew-yet",
      expirationDate: "2026-12-20T00:00:00.000Z",
    });
    expect(await connectLabsDrive(project, s.deps)).toMatchObject({
      state: "live",
      renewal: { endsAt: "2026-12-20T00:00:00.000Z" },
    });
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

  it("says when Labs refuses the sync, its words kept as the detail", async () => {
    logIn();
    const s = services();
    s.sync.status = "approved";
    s.remote.state = "refused";
    s.remote.error = "403 Forbidden";
    expect(await connectLabsDrive(project, s.deps)).toMatchObject({
      state: "error",
      message: LABS_REFUSED_SYNC,
      detail: "403 Forbidden",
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

  it("says plainly when Labs refuses the app, its words kept as the detail", async () => {
    logIn();
    const s = services();
    s.routes[LABS_API].RegisterApp = () => {
      throw new Refusal("Not allowed: BUILDER or ADMIN only", "FORBIDDEN");
    };
    expect(await connectLabsDrive(project, s.deps)).toEqual({
      state: "error",
      message: "Vetra Labs refused this step.",
      detail: "Not allowed: BUILDER or ADMIN only",
    });
  });

  it("says plainly when Labs holds another drive for the app", async () => {
    logIn();
    const s = services();
    const refusal = `The app ${appDid} has the drive other-1; a drive is set once. Join that drive instead.`;
    s.routes[LABS_API].EnsurePackageDrive = () => {
      throw new Refusal(refusal, "BAD_USER_INPUT");
    };
    expect(await connectLabsDrive(project, s.deps)).toEqual({ state: "error", message: ANOTHER_DRIVE, detail: refusal });
    expect(opsAt(s.calls, REACTOR_API)).toEqual([]);
  });

  it("says an app another owner registered in plain words, Renown's kept as the detail", async () => {
    logIn();
    const s = services({ owner: { [appDid]: "0x00000000000000000000000000000000000000bb" } });
    expect(await connectLabsDrive(project, s.deps)).toEqual({
      state: "owned-elsewhere",
      message: OWNED_ELSEWHERE,
      detail: `The app ${appDid} is registered already`,
    });
  });

  it("asks for ph login again when Renown takes the login for no login of its own", async () => {
    logIn();
    const s = services();
    const gate = "a host session cannot administer your apps; use ph login or the Renown console";
    s.routes[RENOWN_API].App = () => {
      throw new Refusal(gate, "FORBIDDEN");
    };
    expect(await connectLabsDrive(project, s.deps)).toEqual({
      state: "error",
      message: loginPredates(RENOWN),
      detail: gate,
    });
    expect(loginPredates(RENOWN)).toBe(
      "Your login predates the current Renown; run `ph login --renown-url https://renown.acme.example` again.",
    );
  });

  it("says plainly when Studio's switchboard is older than this Studio", async () => {
    logIn();
    const s = services();
    const missing = 'Cannot query field "syncSessionStatus" on type "Query".';
    s.routes[REACTOR_API].SyncSessionStatus = () => {
      throw new Refusal(missing, "GRAPHQL_VALIDATION_FAILED");
    };
    expect(await connectLabsDrive(project, s.deps)).toEqual({ state: "error", message: OLDER_SYNC, detail: missing });

    // A remote row without its dead letters (no `Remote.deadLetters` yet): the same.
    s.sync.status = "approved";
    s.routes[REACTOR_API].SyncSessionStatus = () => ({ syncSessionStatus: { ...s.sync, label: "sync", appDid } });
    const noDeadLetters = 'Cannot query field "deadLetters" on type "Remote".';
    s.routes[REACTOR_API].PublishDrive = () => {
      throw new Refusal(noDeadLetters);
    };
    expect(await connectLabsDrive(project, s.deps)).toEqual({ state: "error", message: OLDER_SYNC, detail: noDeadLetters });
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

    // Not yet given: still waiting, and asked no sooner than 2 s apart.
    now += 1000;
    await connection.tick();
    now += 1000;
    await connection.tick();
    expect(connection.latest.state).toBe("approval-pending");
    expect(opsAt(s.calls, REACTOR_API).filter((op) => op === "SyncSessionStatus")).toHaveLength(2);

    s.sync.status = "approved";
    now += 2000;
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

  it("says why a waiting approval stopped, with the switchboard's reason; Connect asks for a new one", async () => {
    logIn();
    const s = services();
    let now = 1_000_000;
    const connection = new LabsDriveConnection(project, { ...s.deps, now: () => now });
    await connection.tick();
    expect(connection.latest.state).toBe("approval-pending");

    const reason = "This data folder withdrew the credential.";
    Object.assign(s.sync, { status: "withdrawn", approvalUrl: null, code: null, reason });
    now += 2000;
    await connection.tick();
    expect(connection.latest).toEqual({
      state: "error",
      message: "The sync's approval was withdrawn on this computer. Connect to ask Renown for a new one.",
      detail: reason,
      driveId: DRIVE_ID,
      url: DRIVE_URL,
    });

    expect(await connection.connect()).toMatchObject({ state: "approval-pending", link: APPROVAL_URL });
    expect(opsAt(s.calls, REACTOR_API).filter((op) => op === "SyncSessionApproval")).toHaveLength(2);
  });

  it("asks for the approval again when Labs refuses the sync after it ended, then publishes again", async () => {
    logIn();
    const s = services();
    s.sync.status = "approved";
    let now = 1_000_000;
    const connection = new LabsDriveConnection(project, { ...s.deps, now: () => now });
    await connection.tick();
    expect(connection.state()).toMatchObject({ state: "live" });

    // The approval ended: the switchboard syncs anonymously, Labs refuses it.
    Object.assign(s.sync, { status: "expired" });
    Object.assign(s.remote, { state: "refused", error: "401 Unauthorized" });
    now += 10_000;
    await connection.tick();
    expect(connection.state()).toMatchObject({ state: "approval-pending", link: APPROVAL_URL, again: true });

    now += 2000;
    await connection.tick();
    expect(connection.latest).toMatchObject({ state: "approval-pending", again: true });

    Object.assign(s.sync, { status: "approved" });
    Object.assign(s.remote, { state: "live", error: null });
    now += 2000;
    await connection.tick();
    expect(connection.state()).toMatchObject({ state: "live", driveId: DRIVE_ID });
    expect(s.published).toEqual([DRIVE_URL, DRIVE_URL]);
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

describe("the company's Labs, looked up again", () => {
  const unreachable: LabsLookup = { kind: "unreachable", renownUrl: RENOWN, error: "no answer within 15 s" };
  const none: LabsLookup = { kind: "none", reason: "no-labs", renownUrl: RENOWN };

  /** The run's lookup: `held` until a refresh, which takes `next`. */
  function lookups(first: LabsLookup) {
    const l = { held: first, next: first };
    const refreshLabs = vi.fn(() => {
      l.held = l.next;
      return Promise.resolve(l.held);
    });
    return { l, refreshLabs, labs: () => Promise.resolve(l.held) };
  }

  it("every minute while the company's Renown cannot be reached, then connects", async () => {
    logIn();
    const s = services();
    s.sync.status = "approved";
    const { l, refreshLabs, labs } = lookups(unreachable);
    let now = 1_000_000;
    const connection = new LabsDriveConnection(project, { ...s.deps, labs, refreshLabs, now: () => now });

    await connection.tick();
    expect(connection.latest).toEqual({ state: "no-labs" });
    now += LOOKUP_RETRY_MS / 2;
    await connection.tick();
    expect(refreshLabs).not.toHaveBeenCalled();
    now += LOOKUP_RETRY_MS / 2;
    await connection.tick();
    expect(refreshLabs).toHaveBeenCalledTimes(1);
    expect(connection.latest).toEqual({ state: "no-labs" });

    l.next = found;
    now += LOOKUP_RETRY_MS;
    await connection.tick();
    expect(refreshLabs).toHaveBeenCalledTimes(2);
    expect(connection.latest.state).toBe("live");
  });

  it("every ten minutes while it announces none, and on every Connect", async () => {
    logIn();
    const s = services();
    s.sync.status = "approved";
    const { l, refreshLabs, labs } = lookups(none);
    let now = 1_000_000;
    const connection = new LabsDriveConnection(project, { ...s.deps, labs, refreshLabs, now: () => now });

    await connection.tick();
    now += LOOKUP_RETRY_MS;
    await connection.tick();
    expect(refreshLabs).not.toHaveBeenCalled();
    now += LOOKUP_RECHECK_MS;
    await connection.tick();
    expect(refreshLabs).toHaveBeenCalledTimes(1);
    expect(connection.latest).toEqual({ state: "no-labs" });

    l.next = found;
    expect((await connection.connect()).state).toBe("live");
    expect(refreshLabs).toHaveBeenCalledTimes(2);
    expect((await connection.connect()).state).toBe("live");
    expect(refreshLabs).toHaveBeenCalledTimes(3);
  });
});
