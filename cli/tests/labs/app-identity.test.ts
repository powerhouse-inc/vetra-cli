/**
 * The app at the company Renown (`labs/app-identity.ts`): registered once,
 * as the login, with a proof the founding key signs; left alone when the
 * caller owns it; `owned-elsewhere` in Renown's words; the repository
 * attached when Renown lists none.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession } from "@powerhousedao/shared/clis/sessions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appKeyPath,
  ensureAppRegistered,
  NO_APP_IDENTITY,
  projectAppDid,
  type AppRegistrationDeps,
} from "../../src/labs/app-identity.js";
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
const REPO = { repositoryId: "123456789", repository: "acme/shop", productionBranch: "main", token: "ghu_short" };

let project: string;
let appDid: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "vetra-app-identity-"));
  const key = newSession("app");
  mkdirSync(join(project, ".ph"), { recursive: true });
  writeFileSync(appKeyPath(project), JSON.stringify({ did: key.did, keyPair: key.key }));
  writeFileSync(join(project, "powerhouse.config.json"), JSON.stringify({ app: { did: key.did } }));
  appDid = key.did;
});
afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function setup(o: { owner?: Record<string, string>; github?: AppRegistrationDeps["github"] } = {}) {
  const renown = fakeRenown({ caller: OWNER, owner: o.owner });
  const calls: Call[] = [];
  const deps: AppRegistrationDeps = {
    renownUrl: RENOWN,
    caller: { address: OWNER, chainId: 1 },
    bearer: bearerFor,
    fetch: fakeFetch({ [RENOWN_API]: renown.routes }, calls),
    discover,
    ...(o.github ? { github: o.github } : {}),
  };
  return { renown, calls, deps };
}

describe("registering the app at the company Renown", () => {
  it("registers it as the login, with a proof the founding key signs for Renown's challenge", async () => {
    const { renown, calls, deps } = setup();
    expect(await ensureAppRegistered(project, deps)).toEqual({
      kind: "registered",
      appDid,
      already: false,
      repository: { kind: "no-repository" },
    });
    expect(calls.map((c) => c.op)).toEqual(["App", "AppRegistrationChallenge", "RegisterApp"]);
    // Every call carries the login's bearer for the Renown's API host.
    expect(new Set(calls.map((c) => c.bearer))).toEqual(new Set(["bearer-for:renown-api.acme.example"]));
    expect(renown.apps.get(appDid)?.ownerAddress).toBe(OWNER);
  });

  it("leaves an app the caller owns as it is", async () => {
    const { renown, calls, deps } = setup();
    renown.apps.set(appDid, { appDid, ownerAddress: OWNER, keys: [{ repository: "acme/shop", disabled: false }] });
    expect(await ensureAppRegistered(project, deps)).toEqual({
      kind: "registered",
      appDid,
      already: true,
      repository: { kind: "listed" },
    });
    expect(calls.map((c) => c.op)).toEqual(["App"]);
  });

  it("says when another owner holds the DID, in Renown's words", async () => {
    const { calls, deps } = setup({ owner: { [appDid]: "0xbb" } });
    expect(await ensureAppRegistered(project, deps)).toEqual({
      kind: "owned-elsewhere",
      appDid,
      message: `The app ${appDid} is registered already`,
    });
    expect(calls.map((c) => c.op)).toEqual(["App", "AppRegistrationChallenge", "RegisterApp"]);
  });

  it("attaches the repository GitHub proves when Renown lists none", async () => {
    const github = vi.fn(async () => REPO);
    const { renown, calls, deps } = setup({ github });
    const result = await ensureAppRegistered(project, deps);
    expect(result).toMatchObject({ kind: "registered", repository: { kind: "attached", repository: "acme/shop" } });
    expect(calls.map((c) => c.op)).toEqual([
      "App",
      "AppRegistrationChallenge",
      "RegisterApp",
      "AppActionChallenge",
      "AttachRepository",
    ]);
    expect(renown.attached[0]).toMatchObject({
      appDid,
      repositoryId: "123456789",
      repository: "acme/shop",
      productionBranch: "main",
      proof: "ghu_short",
    });

    // Registered and attached: the next start asks once and changes nothing.
    calls.length = 0;
    github.mockClear();
    expect(await ensureAppRegistered(project, deps)).toMatchObject({ already: true, repository: { kind: "listed" } });
    expect(calls.map((c) => c.op)).toEqual(["App"]);
    expect(github).not.toHaveBeenCalled();
  });

  it("reports a refused attach and keeps the registration", async () => {
    const { renown, deps } = setup({ github: async () => REPO });
    renown.routes.AttachRepository = () => {
      throw new Refusal("proof: GitHub refused the token", "INVALID_PROOF");
    };
    expect(await ensureAppRegistered(project, deps)).toMatchObject({
      kind: "registered",
      repository: { kind: "error", message: "proof: GitHub refused the token" },
    });
  });

  it("asks for an app identity when the project has no founding key, and calls nothing", async () => {
    rmSync(appKeyPath(project));
    const { calls, deps } = setup();
    expect(await ensureAppRegistered(project, deps)).toEqual({ kind: "no-app-identity", message: NO_APP_IDENTITY });
    expect(calls).toEqual([]);
    // The config's DID still names the app (a clone without the key).
    expect(projectAppDid(project)).toBe(appDid);
  });

  it("refuses a key that is not the app the config names", async () => {
    writeFileSync(join(project, "powerhouse.config.json"), JSON.stringify({ app: { did: "did:key:zOther" } }));
    const { calls, deps } = setup();
    expect(await ensureAppRegistered(project, deps)).toMatchObject({ kind: "error" });
    expect(calls).toEqual([]);
  });
});
