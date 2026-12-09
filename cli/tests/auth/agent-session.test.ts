/**
 * The Studio agent's session (`auth/renown.ts`): the pseudonym's, issued at
 * its first write with no click; a Renown wallet's, approved once at
 * Renown's console ("Authorize agent"); withdrawn at once by "Withdraw". The
 * console itself is renown's (`pollSessionApproval`): here it is replaced by
 * a wallet that approves, keeping what renown keeps.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listCredentialRecords,
  writeCredentialRecord,
  type CredentialLike,
} from "@powerhousedao/shared/clis/credential-records";
import { ensurePseudonym, loginPaths } from "@powerhousedao/shared/clis/identity";
import { newSession, readSessionFile, writeSessionFile } from "@powerhousedao/shared/clis/sessions";
import { fetchWithBearer } from "@powerhousedao/reactor-browser/graphql-client";
import { bearerAudiences, BEARER_AUDIENCE_CLAIM } from "@renown/sdk/bearer-audience";
import { verifyAuthBearerToken } from "@renown/sdk/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bearerHost, claimsOf } from "./bearer-hosts.js";

const OWNER = "0x00000000000000000000000000000000000000aa";
const ATTACKER = "0x00000000000000000000000000000000000000bb";
const RENOWN = "https://renown.example";

/** What the wallet answering the console approves with. */
let approver = OWNER;
/** Set to hold a poll until released (the race of two confirms). */
let hold: Promise<void> | undefined;
/** Called once the held poll has started. */
let held: (() => void) | undefined;

function walletCredential(address: string, sessionDid: string): CredentialLike {
  const now = Date.now();
  return {
    id: `urn:uuid:${Math.random().toString(16).slice(2)}`,
    issuer: { id: `did:pkh:eip155:1:${address.toLowerCase()}`, ethereumAddress: address },
    credentialSubject: { id: sessionDid, app: "renown-app" },
    issuanceDate: new Date(now).toISOString(),
    expirationDate: new Date(now + 30 * 86_400_000).toISOString(),
    proof: { proofValue: "0x00" },
  };
}

vi.doMock("@renown/sdk/identity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@renown/sdk/identity")>();
  return {
    ...actual,
    // The person approves with `approver`'s wallet: kept as renown keeps it.
    pollSessionApproval: vi.fn(
      async (o: Parameters<typeof actual.pollSessionApproval>[0]) => {
        if (hold) {
          const waiting = hold;
          hold = undefined;
          held?.();
          await waiting;
          return { status: "pending" as const };
        }
        if (o.accept && !o.accept(approver)) return { status: "refused" as const, address: approver };
        const session = readSessionFile(o.approval.file)!;
        const credential = walletCredential(approver, session.did);
        writeSessionFile(o.approval.file, { ...session, credential });
        if (o.target?.dataDir) {
          writeCredentialRecord({ dataDir: o.target.dataDir, credential, source: "cli" });
        }
        return { status: "ready" as const, address: approver, credential: credential as never };
      },
    ),
  };
});

const agent = await import("../../src/auth/renown.js");
const { readAgentStatus, AGENT_LABEL, agentApprovalRenownFile } = await import("../../src/auth/agent-files.js");

let root: string;
let workdir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vetra-agent-"));
  workdir = join(root, "project");
  mkdirSync(workdir);
  vi.stubEnv("PH_IDENTITY_HOME", join(root, "identities"));
  vi.stubEnv("PH_USER_DATA_DIR", undefined);
  vi.stubEnv("PH_IDENTITY_KEY", undefined);
  vi.stubEnv("PH_IDENTITY_PASSWORD", undefined);
  vi.stubEnv("ADMINS", OWNER);
  vi.stubEnv("VETRA_ENVIRONMENT_ID", undefined);
  approver = OWNER;
});
afterEach(() => {
  agent.setRequireAdminIdentity(undefined);
  vi.unstubAllEnvs();
  bearerAudiences.clear();
  rmSync(root, { recursive: true, force: true });
});

/** A Renown login as `ph login` leaves it in the home folder. */
function logIn(address = OWNER) {
  const paths = loginPaths();
  mkdirSync(paths.dir, { recursive: true });
  const session = newSession("unused");
  writeFileSync(paths.keypair, JSON.stringify(session.key));
  writeFileSync(
    paths.file,
    JSON.stringify({
      user: {
        address,
        chainId: 1,
        credential: { id: "urn:uuid:login", expirationDate: new Date(Date.now() + 86_400_000).toISOString() },
      },
    }),
  );
}

describe("the agent of a local Studio, nobody logged in", () => {
  it("acts as the pseudonym, its credential issued at the first write with no click", async () => {
    expect(await agent.getAuthState(workdir)).toEqual({ authenticated: true, kind: "pseudonym" });
    expect(await agent.getAgentBearer(workdir)).toBeUndefined();

    const session = await agent.openAgentSession(workdir);
    expect(session.signer.app).toEqual({ name: AGENT_LABEL, key: session.credential.credentialSubject.id });
    const state = await agent.getAuthState(workdir);
    expect(state).toMatchObject({ authenticated: true, kind: "pseudonym", address: session.signer.user.address });
    expect(state.who).toMatch(/^Anonymous 0x/);
    expect(listCredentialRecords({ dataDir: workdir })).toMatchObject([{ label: AGENT_LABEL, source: "cli" }]);

    const bearer = await agent.getAgentBearer(workdir);
    const verified = bearer && (await verifyAuthBearerToken(bearer));
    expect(verified && verified.issuer).toBe(session.signer.app.key);
    // Renown knows no pseudonym: cloud services get no bearer.
    expect(await agent.getBearerToken(workdir, RENOWN, { aud: "switchboard.example" })).toBeNull();
    expect(await agent.getRegistryToken(workdir, RENOWN, "https://registry.example")).toBeNull();
    const { listMyEnvironments, NOT_AUTHENTICATED } = await import("../../src/cloud/environments-read.js");
    const host = await bearerHost("f3g");
    try {
      const config = { cloudRenownUrl: RENOWN, cloudSwitchboardUrl: host.origin } as never;
      await expect(listMyEnvironments({ workdir, config })).rejects.toThrow(NOT_AUTHENTICATED);
      // Refused before anything was sent.
      expect(host.seen).toEqual([]);
    } finally {
      await host.close();
    }
  });

  it("stops at once when withdrawn, and acts again only when authorized again", async () => {
    await agent.openAgentSession(workdir);
    const changes = vi.fn();
    const off = agent.onAgentChange(workdir, changes);
    expect(await agent.logoutAuth(workdir)).toMatchObject({ authenticated: false, withdrawn: true });
    expect(changes).toHaveBeenCalledTimes(1);
    expect(listCredentialRecords({ dataDir: workdir })).toEqual([]);
    await expect(agent.openAgentSession(workdir)).rejects.toThrow(agent.AgentNotAuthorizedError);
    expect(await agent.getAgentBearer(workdir)).toBeUndefined();

    // A credential issued after the withdrawal lifts it: a later millisecond.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await agent.startAuth(workdir, RENOWN)).toMatchObject({ authenticated: true, kind: "pseudonym" });
    expect(changes).toHaveBeenCalledTimes(2);
    expect(listCredentialRecords({ dataDir: workdir })).toHaveLength(1);
    off();
  });
});

describe("the agent's bearers on the Studio's switchboard (F3g)", () => {
  /** A GraphQL POST to `url`, bearing `token` when there is one. */
  const poster = (url: string) => (token: string | undefined) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ query: "{ __typename }" }),
    });

  it("name the host they go to: a 6.4 host takes them, and refuses one that names none", async () => {
    await agent.openAgentSession(workdir);
    const { studioIdentity } = await import("../../src/auth/studio-identity.js");
    const identity = await studioIdentity({ workdir, config: {} });
    const host = await bearerHost("f3g");
    try {
      const send = poster(`${host.origin}/graphql`);
      // A bearer minted without the host it goes to.
      expect((await send(await agent.getAgentBearer(workdir))).status).toBe(401);
      expect(host.seen.at(-1)).toMatchObject({ verdict: "refused", reason: "audience-missing" });

      const { response } = await fetchWithBearer(`${host.origin}/graphql`, identity.tokenProvider, send);
      expect(response.status).toBe(200);
      expect(host.seen.at(-1)).toMatchObject({ verdict: "taken", claims: { aud: host.authority } });
      expect(host.seen).toHaveLength(2);
    } finally {
      await host.close();
    }
  });

  it("go once more without aud to a host older than 6.4, which refuses any aud", async () => {
    await agent.openAgentSession(workdir);
    const { studioIdentity } = await import("../../src/auth/studio-identity.js");
    const identity = await studioIdentity({ workdir, config: {} });
    const host = await bearerHost("pre-f3g");
    try {
      const { response } = await fetchWithBearer(`${host.origin}/graphql`, identity.tokenProvider, poster(`${host.origin}/graphql`));
      expect(response.status).toBe(200);
      expect(host.seen.map((s) => s.verdict)).toEqual(["refused", "taken"]);
      expect(host.seen[0]?.claims?.aud).toBe(host.authority);
      const retry = host.seen[1]?.claims ?? {};
      expect(retry.aud).toBeUndefined();
      expect(retry[BEARER_AUDIENCE_CLAIM]).toBe(1);
      // A bearer that names no host lives a minute at most.
      expect(Number(retry.exp) - Date.now() / 1000).toBeLessThanOrEqual(60);
    } finally {
      await host.close();
    }
  });
});

describe("the agent of a pseudonym locked with a password", () => {
  it("says it cannot sign, the Studio having no terminal to ask on, until the password is given", async () => {
    await ensurePseudonym({
      dataDir: workdir,
      password: "secret",
      kdf: { n: 1024, r: 8, p: 1, dklen: 32 },
    });
    expect(await agent.getAuthState(workdir)).toMatchObject({
      authenticated: false,
      kind: "pseudonym",
      locked: true,
    });
    expect(await agent.startAuth(workdir, RENOWN)).toMatchObject({ error: "locked" });
    await expect(agent.openAgentSession(workdir)).rejects.toThrow(agent.AgentLockedError);

    vi.stubEnv("PH_IDENTITY_PASSWORD", "secret");
    expect(await agent.getAuthState(workdir)).toMatchObject({ authenticated: true, kind: "pseudonym" });
    const session = await agent.openAgentSession(workdir);
    expect(session.signer.app.name).toBe(AGENT_LABEL);
  });
});

describe("the agent's approval at the project's Renown", () => {
  const ACME = "https://renown.acme.example";
  /** The project names `url` as its Renown (none when undefined). */
  function tieProject(url?: string) {
    writeFileSync(
      join(workdir, "powerhouse.config.json"),
      JSON.stringify(url ? { auth: { admins: [], renown: { url } } } : {}),
    );
  }
  /** "Authorize agent" at `renownUrl`, approved by OWNER's wallet. */
  async function approveAt(renownUrl: string) {
    logIn();
    await agent.startAuth(workdir, renownUrl);
    await agent.confirmAuth(workdir, renownUrl, 0);
  }

  it("needs approval again when approved before, at no recorded Renown", async () => {
    await approveAt(ACME);
    rmSync(agentApprovalRenownFile(workdir), { force: true });
    tieProject(ACME);
    expect(readAgentStatus(workdir)).toMatchObject({ authorized: false, needsApproval: true });
    tieProject();
    expect(readAgentStatus(workdir)).toMatchObject({ authorized: true });
  });

  it("keeps an approval recorded at the project's Renown", async () => {
    await approveAt(`${ACME}/`);
    tieProject(ACME);
    expect(readAgentStatus(workdir)).toMatchObject({ kind: "renown", authorized: true });
  });

  it("needs approval again when approved at another Renown", async () => {
    await approveAt("https://www.renown.id");
    tieProject(ACME);
    expect(readAgentStatus(workdir)).toMatchObject({
      authorized: false,
      needsApproval: true,
      approvedAt: "https://www.renown.id",
    });
  });

  it("bears for the project's preview and registry, and refuses only Vetra Cloud", async () => {
    await approveAt(ACME);
    tieProject(ACME);
    const { getPreviewAuthToken } = await import("../../src/helpers/reactor-project-preview.js");
    const preview = "http://127.0.0.1:4001/graphql";
    const token = await getPreviewAuthToken(workdir, { cloudRenownUrl: "https://www.renown.id" }, { url: preview });
    expect(claimsOf(token!)?.aud).toBe(preview);
    const registry = await agent.getRegistryToken(workdir, "https://www.renown.id", "https://registry.acme.example");
    expect(claimsOf(registry!)?.aud).toBe("https://registry.acme.example");
    await expect(
      agent.getBearerToken(workdir, "https://www.renown.id", { aud: "switchboard.vetra.io" }),
    ).rejects.toThrow(agent.CloudNeedsVetraRenownError);
  });

  it("records the Renown it confirmed at, and forgets it on withdraw", async () => {
    await approveAt(ACME);
    expect(JSON.parse(readFileSync(agentApprovalRenownFile(workdir), "utf8"))).toEqual({ renownUrl: ACME });
    await agent.logoutAuth(workdir);
    expect(existsSync(agentApprovalRenownFile(workdir))).toBe(false);
  });
});

describe("the agent in a project tied to a Renown", () => {
  it("acts for the login at the project's Renown, not at the default's", () => {
    const COMPANY = "https://renown.acme.example";
    const OTHER = "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359";
    // A login at the default Renown, in the top-level slot...
    logIn(OTHER);
    // ...and one at the company's, in the folder ph login keeps it in.
    const company = join(process.env.PH_IDENTITY_HOME!, "renown", "renown.acme.example");
    mkdirSync(company, { recursive: true });
    writeFileSync(join(company, ".keypair.json"), JSON.stringify(newSession("unused").key));
    writeFileSync(
      join(company, ".renown.json"),
      JSON.stringify({
        renownUrl: COMPANY,
        version: 2,
        user: {
          address: OWNER,
          chainId: 1,
          credential: { id: "urn:uuid:company", expirationDate: new Date(Date.now() + 86_400_000).toISOString() },
        },
      }),
    );
    // The project names the company's Renown, as ph init --renown writes it.
    writeFileSync(
      join(workdir, "powerhouse.config.json"),
      JSON.stringify({ auth: { admins: [], renown: { url: COMPANY } } }),
    );

    const status = readAgentStatus(workdir);
    expect(status.kind).toBe("renown");
    // Checksummed as the login file is read; OWNER is written in lower case.
    expect(status.address?.toLowerCase()).toBe(OWNER.toLowerCase());
  });
});

describe("the agent of a Renown user", () => {
  it("needs the console approval, then signs as the wallet that gave it", async () => {
    logIn();
    expect(await agent.getAuthState(workdir)).toMatchObject({ authenticated: false, kind: "renown" });
    await expect(agent.openAgentSession(workdir)).rejects.toThrow(agent.AgentNotAuthorizedError);

    const started = await agent.startAuth(workdir, RENOWN);
    const page = new URL(started.pending!.loginUrl);
    expect(page.origin + page.pathname).toBe(`${RENOWN}/console`);
    expect(page.searchParams.get("app")).toBe(AGENT_LABEL);
    expect(page.searchParams.get("connect")).toMatch(/^did:key:/);

    const confirmed = await agent.confirmAuth(workdir, RENOWN, 0);
    expect(confirmed).toMatchObject({ authenticated: true, kind: "renown", address: OWNER });
    expect(confirmed.pending).toBeUndefined();
    const session = await agent.openAgentSession(workdir);
    expect(session.signer.user.address).toBe(OWNER);
    expect(session.signer.app).toEqual({ name: "renown-app", key: page.searchParams.get("connect") });
    const cloud = await agent.getBearerToken(workdir, RENOWN, { aud: "switchboard.example" });
    expect(claimsOf(cloud!)?.aud).toBe("switchboard.example");
    const registry = await agent.getRegistryToken(workdir, RENOWN, "https://registry.example");
    const verified = registry && (await verifyAuthBearerToken(registry, { audience: "https://registry.example" }));
    expect(verified && verified.payload.aud).toBe("https://registry.example");

    // Withdraw forgets the approval: a new one is needed.
    expect(await agent.logoutAuth(workdir)).toMatchObject({ authenticated: false, kind: "renown" });
    expect(readSessionFile(join(workdir, ".ph", "sessions", "vetra-agent-vetra-agent.json"))?.credential).toBeUndefined();
  });

  it("bears for the preview's switchboard and its MCP endpoint, naming the host they go to", async () => {
    logIn();
    await agent.startAuth(workdir, RENOWN);
    await agent.confirmAuth(workdir, RENOWN, 0);
    const { getPreviewAuthToken, listPreviewDocuments } = await import(
      "../../src/helpers/reactor-project-preview.js"
    );
    const config = { cloudRenownUrl: RENOWN };
    const host = await bearerHost("f3g", () => ({ data: { findDocuments: { items: [] } } }));
    try {
      const url = `${host.origin}/graphql`;
      // A bearer that names no host is refused.
      const bare = await agent.getBearerToken(workdir, RENOWN, { aud: false });
      await expect(listPreviewDocuments(url, "preview", bare!)).rejects.toThrow(/401/);
      expect(host.seen.at(-1)).toMatchObject({ verdict: "refused", reason: "audience-missing" });

      // spec-preview-*: the switchboard's URL, whose authority the host matches.
      const token = await getPreviewAuthToken(workdir, config, { url });
      expect(await listPreviewDocuments(url, "preview", token)).toEqual([]);
      expect(host.seen.at(-1)).toMatchObject({ verdict: "taken", claims: { aud: url } });

      // The MCP endpoint's: the aud the client names; false for an older host's retry.
      const mcp = `${host.origin}/mcp`;
      expect(claimsOf((await getPreviewAuthToken(workdir, config, { url: mcp, aud: host.authority }))!)?.aud).toBe(
        host.authority,
      );
      const retry = claimsOf((await getPreviewAuthToken(workdir, config, { url: mcp, aud: false }))!);
      expect(retry?.aud).toBeUndefined();
      expect(retry?.[BEARER_AUDIENCE_CLAIM]).toBe(1);
    } finally {
      await host.close();
    }
  });

  it("reads Vetra Cloud with a bearer for its host, once more without aud at an older one", async () => {
    logIn();
    await agent.startAuth(workdir, RENOWN);
    await agent.confirmAuth(workdir, RENOWN, 0);
    const { listMyEnvironments } = await import("../../src/cloud/environments-read.js");
    const host = await bearerHost("pre-f3g", () => ({ data: { myEnvironments: [] } }));
    try {
      const config = { cloudRenownUrl: RENOWN, cloudSwitchboardUrl: host.origin } as never;
      expect(await listMyEnvironments({ workdir, config }, "ALL")).toEqual([]);
      expect(host.seen.map((s) => [s.verdict, s.claims?.aud])).toEqual([
        ["refused", host.authority],
        ["taken", undefined],
      ]);
    } finally {
      await host.close();
    }
  });

  it("reports when the pending approval started and its age, by the daemon's clock", async () => {
    logIn();
    const before = Date.now();
    const started = await agent.startAuth(workdir, RENOWN);
    const startedAt = started.pending!.startedAt;
    expect(startedAt).toBeGreaterThanOrEqual(before);
    expect(started.pending?.ageMs).toBe(0);
    const now = vi.spyOn(Date, "now").mockReturnValue(startedAt + 90_000);
    try {
      expect((await agent.getAuthState(workdir)).pending).toEqual({
        loginUrl: started.pending!.loginUrl,
        startedAt,
        ageMs: 90_000,
      });
    } finally {
      now.mockRestore();
    }
  });

  it("a confirm that loses the race reports the completed approval", async () => {
    logIn();
    await agent.startAuth(workdir, RENOWN);
    let release!: () => void;
    hold = new Promise((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (held = resolve));
    const loser = agent.confirmAuth(workdir, RENOWN, 8000);
    await started;
    const winner = await agent.confirmAuth(workdir, RENOWN, 8000);
    expect(winner).toMatchObject({ authenticated: true, address: OWNER });
    release();
    await expect(loser).resolves.toMatchObject({ authenticated: true, address: OWNER });
  });
});

describe("a cloud Studio's agent: the owner's approval only", () => {
  beforeEach(() => agent.setRequireAdminIdentity(true));

  it("never acts as a pseudonym", async () => {
    expect(await agent.getAuthState(workdir)).toMatchObject({ authenticated: false, kind: "renown" });
    await expect(agent.openAgentSession(workdir)).rejects.toThrow(agent.AgentNotAuthorizedError);
    expect(readAgentStatus(workdir).needsApproval).toBe(true);
  });

  it("refuses a non-owner wallet's approval and keeps nothing of it", async () => {
    approver = ATTACKER;
    await agent.startAuth(workdir, RENOWN);
    expect(await agent.confirmAuth(workdir, RENOWN, 0, { requireAdmin: true })).toEqual({
      authenticated: false,
      error: "not-owner",
    });
    expect(listCredentialRecords({ dataDir: workdir })).toEqual([]);
  });

  it("keeps the owner's approval; with ADMINS unset, fails closed", async () => {
    await agent.startAuth(workdir, RENOWN);
    expect(await agent.confirmAuth(workdir, RENOWN, 0, { requireAdmin: true })).toMatchObject({
      authenticated: true,
      address: OWNER,
    });
    vi.stubEnv("ADMINS", "");
    expect(await agent.getAuthState(workdir)).toMatchObject({ authenticated: false });
  });

  it("drops an approval stored for a wallet that is not the owner", async () => {
    // Approved in a local Studio first, by a logged-in Renown user.
    agent.setRequireAdminIdentity(false);
    logIn(ATTACKER);
    approver = ATTACKER;
    await agent.startAuth(workdir, RENOWN);
    await agent.confirmAuth(workdir, RENOWN, 0);
    expect(await agent.getAuthState(workdir)).toMatchObject({ authenticated: true, address: ATTACKER });

    agent.setRequireAdminIdentity(true);
    expect(await agent.getAuthState(workdir)).toMatchObject({ authenticated: false });
    expect(readSessionFile(join(workdir, ".ph", "sessions", "vetra-agent-vetra-agent.json"))?.credential).toBeUndefined();
    expect(await agent.getBearerToken(workdir, RENOWN, { aud: "switchboard.example" })).toBeNull();
  });
});
