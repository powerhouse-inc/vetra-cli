/**
 * The app at the company Renown: Studio registers the project's founding key
 * (`.ph/app.key.json`, minted by `ph init` or `ph identity app`) as an app
 * owned by the person whose `ph login` acts, then attaches the project's
 * GitHub repository when Renown lists none. Renown takes these only from the
 * login's own session (label `ph`, no host); each change carries a fresh
 * proof the founding key signs: a Renown bearer whose `aud` is the challenge
 * Renown issued and whose subject is the caller's address.
 *
 * The key file and `app.did` are read as `@powerhousedao/shared/clis/app-identity`
 * reads them (`appKeyPath`, `readAppKeyFile`, `readConfigAppDid`); that module
 * is not in the published shared package Studio builds against yet.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  createAuthBearerToken,
  DEFAULT_RENOWN_NETWORK_ID,
  discoverSwitchboard,
  MemoryKeyStorage,
  RenownCryptoBuilder,
  type JwkKeyPair,
} from "@renown/sdk";
import { bearerAudienceOf } from "@renown/sdk/bearer-audience";
import { gqlCall, GqlCallError } from "./gql.js";

/** The founding key as `ph init` writes it: renown's key file, with the DID beside it. */
export type AppKeyFile = { did: string; keyPair: JwkKeyPair };

/** Where the project's founding key lives. */
export function appKeyPath(projectDir: string): string {
  return path.join(path.resolve(projectDir), ".ph", "app.key.json");
}

/** The key in `file`; undefined when there is none or it is no founding key. */
export function readAppKeyFile(file: string): AppKeyFile | undefined {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Partial<AppKeyFile> | null;
    return typeof v?.did === "string" &&
      typeof v.keyPair?.publicKey === "object" &&
      typeof v.keyPair.privateKey === "object"
      ? (v as AppKeyFile)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The `app.did` of the project's powerhouse.config.json; undefined when it has none. */
export function readConfigAppDid(projectDir: string): string | undefined {
  try {
    const config = JSON.parse(readFileSync(path.join(path.resolve(projectDir), "powerhouse.config.json"), "utf8")) as {
      app?: { did?: unknown };
    } | null;
    const did = config?.app?.did;
    return typeof did === "string" && did !== "" ? did : undefined;
  } catch {
    return undefined;
  }
}

/** The project's app DID: the config's, else its founding key's. */
export function projectAppDid(projectDir: string): string | undefined {
  return readConfigAppDid(projectDir) ?? readAppKeyFile(appKeyPath(projectDir))?.did;
}

export const NO_APP_IDENTITY = "This project has no app identity on this computer: run `ph identity app`.";

/** A proof of the founding key for `challenge`, naming `address` (the caller). */
export async function foundingKeyProof(
  key: AppKeyFile,
  caller: { address: string; chainId: number },
  challenge: string,
): Promise<string> {
  const crypto = await new RenownCryptoBuilder()
    .withKeyPairStorage(new MemoryKeyStorage(key.keyPair))
    .build();
  if (crypto.did !== key.did) throw new Error("The founding key does not match its DID.");
  return createAuthBearerToken(caller.chainId, DEFAULT_RENOWN_NETWORK_ID, caller.address, crypto.issuer, {
    aud: challenge,
    expiresIn: 300,
  });
}

/** The repository Studio's GitHub sign-in can prove: GitHub's id, `owner/name`, a user token. */
export interface RepositoryProof {
  repositoryId: string;
  repository: string;
  productionBranch: string;
  /** A short-lived GitHub user token of an admin of the repository; Renown uses it once. */
  token: string;
}

export interface AppRegistrationDeps {
  /** The project's company Renown. */
  renownUrl: string;
  /** Who acts: the `ph login` there. */
  caller: { address: string; chainId: number };
  /** The login's bearer for a host. */
  bearer: (aud: string) => Promise<string>;
  fetch?: typeof fetch;
  discover?: typeof discoverSwitchboard;
  /** The project's repository with proof, when Studio's GitHub sign-in holds one. */
  github?: () => Promise<RepositoryProof | undefined>;
}

/** Whether the project's repository is attached at Renown, or why not. */
export type RepositoryAttachment =
  | { kind: "attached"; repository: string }
  | { kind: "listed" }
  | { kind: "no-repository" }
  | { kind: "error"; message: string };

export type AppRegistration =
  | { kind: "registered"; appDid: string; already: boolean; repository: RepositoryAttachment }
  | { kind: "owned-elsewhere"; appDid: string; message: string }
  | { kind: "no-app-identity"; message: string }
  /** `cause`: what Renown (or the way to it) answered, for the caller to word. */
  | { kind: "error"; message: string; cause?: unknown };

type RenownApp = { appDid: string; ownerAddress: string; keys: { repository: string; disabled: boolean }[] };

const APP_QUERY = `query App($appDid: String!) {
  app(appDid: $appDid) { appDid ownerAddress keys { repository disabled } }
}`;
const CHALLENGE = `mutation AppRegistrationChallenge($appDid: String!) {
  appRegistrationChallenge(appDid: $appDid) { challenge expiresAt }
}`;
const REGISTER = `mutation RegisterApp($appDid: String!, $proof: String!) {
  registerApp(appDid: $appDid, proof: $proof) { appDid ownerAddress keys { repository disabled } }
}`;
const ACTION_CHALLENGE = `mutation AppActionChallenge($appDid: String!, $action: String!) {
  appActionChallenge(appDid: $appDid, action: $action) { challenge expiresAt }
}`;
const ATTACH = `mutation AttachRepository($appDid: String!, $repositoryId: String!, $repository: String!, $productionBranch: String!, $proof: String!, $appProof: String!) {
  attachRepository(appDid: $appDid, provider: "github", repositoryId: $repositoryId, repository: $repository, productionBranch: $productionBranch, releaseBranches: [], proof: $proof, appProof: $appProof) { did repository }
}`;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Registers the project's app at the company Renown under the caller, once:
 * an app the caller already owns is left as it is; a DID another owner holds
 * is `owned-elsewhere`, in Renown's words. Then attaches the repository the
 * GitHub sign-in proves when the app lists no key yet.
 */
export async function ensureAppRegistered(workdir: string, deps: AppRegistrationDeps): Promise<AppRegistration> {
  const key = readAppKeyFile(appKeyPath(workdir));
  if (!key) return { kind: "no-app-identity", message: NO_APP_IDENTITY };
  const configDid = readConfigAppDid(workdir);
  if (configDid && configDid !== key.did) {
    return {
      kind: "error",
      message: `powerhouse.config.json names the app ${configDid}, but .ph/app.key.json holds ${key.did}: nothing is registered.`,
    };
  }
  const appDid = key.did;
  let endpoint: string;
  try {
    endpoint = await workloadEndpoint(deps);
  } catch (error) {
    return { kind: "error", message: messageOf(error), cause: error };
  }
  const call = async <T>(query: string, variables: Record<string, unknown>) =>
    gqlCall<T>({
      url: endpoint,
      query,
      variables,
      bearer: await deps.bearer(bearerAudienceOf(endpoint) ?? endpoint),
      fetch: deps.fetch,
    });

  let app: RenownApp | null;
  let already = true;
  try {
    app = (await call<{ app: RenownApp | null }>(APP_QUERY, { appDid })).app;
    if (!app) {
      already = false;
      const { challenge } = (
        await call<{ appRegistrationChallenge: { challenge: string } }>(CHALLENGE, { appDid })
      ).appRegistrationChallenge;
      const proof = await foundingKeyProof(key, deps.caller, challenge);
      app = (await call<{ registerApp: RenownApp }>(REGISTER, { appDid, proof })).registerApp;
    }
  } catch (error) {
    if (error instanceof GqlCallError && error.code === "APP_EXISTS") {
      return { kind: "owned-elsewhere", appDid, message: error.message };
    }
    return { kind: "error", message: messageOf(error), cause: error };
  }

  const repository = await attachRepository(key, app, deps, call);
  return { kind: "registered", appDid, already, repository };
}

async function attachRepository(
  key: AppKeyFile,
  app: RenownApp,
  deps: AppRegistrationDeps,
  call: <T>(query: string, variables: Record<string, unknown>) => Promise<T>,
): Promise<RepositoryAttachment> {
  if (app.keys.length > 0) return { kind: "listed" };
  let proof: RepositoryProof | undefined;
  try {
    proof = await deps.github?.();
  } catch {
    proof = undefined;
  }
  if (!proof) return { kind: "no-repository" };
  try {
    const { challenge } = (
      await call<{ appActionChallenge: { challenge: string } }>(ACTION_CHALLENGE, {
        appDid: key.did,
        action: "attachRepository",
      })
    ).appActionChallenge;
    const appProof = await foundingKeyProof(key, deps.caller, challenge);
    await call(ATTACH, {
      appDid: key.did,
      repositoryId: proof.repositoryId,
      repository: proof.repository,
      productionBranch: proof.productionBranch,
      proof: proof.token,
      appProof,
    });
    return { kind: "attached", repository: proof.repository };
  } catch (error) {
    return { kind: "error", message: messageOf(error) };
  }
}

/** The company Renown's workload API, on the switchboard it names. */
async function workloadEndpoint(deps: AppRegistrationDeps): Promise<string> {
  const discover = deps.discover ?? discoverSwitchboard;
  const { endpoint } = await discover({ baseUrl: deps.renownUrl, timeoutMs: 3000 });
  if (!endpoint) throw new Error(`${deps.renownUrl} does not say where its API is.`);
  return `${new URL(endpoint).origin}/graphql/renown-workload`;
}
