/**
 * The `ph login` at the project's company Renown, as the Cli acts with it
 * for Vetra Labs (`auth/login-session.ts`): none, ended, or signing; its
 * bearer names the host it goes to.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSession } from "@powerhousedao/shared/clis/sessions";
import { carriedCredentialOf, verifyAuthBearerToken } from "@renown/sdk/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getLoginBearer,
  LoginRequiredError,
  loginState,
  loginStatus,
} from "../../src/auth/login-session.js";

const COMPANY = "https://renown.acme.example";
const OWNER = "0x00000000000000000000000000000000000000aa";

let root: string;
let workdir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vetra-login-session-"));
  workdir = join(root, "project");
  mkdirSync(workdir);
  vi.stubEnv("PH_IDENTITY_HOME", join(root, "identities"));
  vi.stubEnv("PH_USER_DATA_DIR", undefined);
  vi.stubEnv("PH_IDENTITY_KEY", undefined);
  vi.stubEnv("PH_CONNECT_RENOWN_URL", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function tieProject(url: string | null = COMPANY) {
  writeFileSync(
    join(workdir, "powerhouse.config.json"),
    JSON.stringify(url ? { auth: { admins: [], renown: { url } } } : {}),
  );
}

/** A login at the company Renown, in the folder `ph login --renown-url` keeps it in. */
function logIn(o: { endsInMs?: number; address?: string } = {}) {
  const dir = join(process.env.PH_IDENTITY_HOME!, "renown", "renown.acme.example");
  mkdirSync(dir, { recursive: true });
  const key = newSession("unused");
  writeFileSync(join(dir, ".keypair.json"), JSON.stringify({ keyPair: key.key }));
  const now = Date.now();
  writeFileSync(
    join(dir, ".renown.json"),
    JSON.stringify({
      renownUrl: COMPANY,
      version: 2,
      user: {
        address: o.address ?? OWNER,
        chainId: 1,
        credential: {
          id: "urn:uuid:login",
          issuer: { id: `did:pkh:eip155:1:${OWNER}`, ethereumAddress: OWNER },
          credentialSubject: { id: key.did, app: "ph" },
          issuanceDate: new Date(now - 1000).toISOString(),
          expirationDate: new Date(now + (o.endsInMs ?? 86_400_000)).toISOString(),
          proof: { proofValue: "0x00" },
        },
      },
    }),
  );
  return key.did;
}

describe("the login at the company Renown", () => {
  it("is none in a project without a company Renown, whatever is logged in", () => {
    tieProject(null);
    logIn();
    expect(loginStatus(workdir)).toEqual({ state: "none" });
  });

  it("is none, ended or signing, at the project's Renown", () => {
    tieProject();
    expect(loginState(workdir)).toBe("none");
    expect(loginStatus(workdir).renownUrl).toBe(COMPANY);
    logIn({ endsInMs: -60_000 });
    expect(loginState(workdir)).toBe("expired");
    logIn();
    expect(loginState(workdir)).toBe("ok");
    expect(loginStatus(workdir).login?.address.toLowerCase()).toBe(OWNER);
  });

  it("bears for the host it is sent to, as the login's own key and wallet", async () => {
    tieProject();
    const keyDid = logIn();
    const bearer = await getLoginBearer(workdir, { aud: "https://Labs.Acme.Example:443/graphql" });
    const verified = await verifyAuthBearerToken(bearer, { audience: "labs.acme.example" });
    expect(verified && verified.payload.aud).toBe("labs.acme.example");
    expect(verified && verified.issuer).toBe(keyDid);
    expect(verified && verified.verifiableCredential.credentialSubject.address.toLowerCase()).toBe(OWNER);
    // It carries the login's own credential (label `ph`), the one Renown's owner fields take.
    const carried = verified ? carriedCredentialOf(verified) : undefined;
    expect(carried?.id).toBe("urn:uuid:login");
    expect(carried?.credentialSubject).toMatchObject({ id: keyDid, app: "ph" });

    const local = await getLoginBearer(workdir, { aud: "http://127.0.0.1:8091/graphql/r" });
    const atSwitchboard = await verifyAuthBearerToken(local, { audience: "127.0.0.1:8091" });
    expect(atSwitchboard && atSwitchboard.payload.aud).toBe("127.0.0.1:8091");
  });

  it("is the person's login while PH_IDENTITY_KEY names a service's key", async () => {
    tieProject();
    const keyDid = logIn();
    vi.stubEnv("PH_IDENTITY_KEY", `0x${"11".repeat(32)}`);
    expect(loginState(workdir)).toBe("ok");
    const bearer = await getLoginBearer(workdir, { aud: "labs.acme.example" });
    const verified = await verifyAuthBearerToken(bearer, { audience: "labs.acme.example" });
    expect(verified && verified.issuer).toBe(keyDid);
    expect(verified ? carriedCredentialOf(verified)?.credentialSubject.app : undefined).toBe("ph");
  });

  it("asks for ph login when there is none, or it ended", async () => {
    tieProject();
    await expect(getLoginBearer(workdir, { aud: "labs.acme.example" })).rejects.toThrow(LoginRequiredError);
    await expect(getLoginBearer(workdir, { aud: "labs.acme.example" })).rejects.toThrow(
      "Sign in with `ph login --renown-url https://renown.acme.example` to connect.",
    );
    logIn({ endsInMs: -60_000 });
    const ended = await getLoginBearer(workdir, { aud: "labs.acme.example" }).catch((e: unknown) => e);
    expect(ended).toBeInstanceOf(LoginRequiredError);
    expect((ended as LoginRequiredError).state).toBe("expired");
    expect((ended as Error).message).toContain("The login at https://renown.acme.example has ended.");
  });
});
