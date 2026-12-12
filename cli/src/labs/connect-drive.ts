/**
 * Studio connects its drive to the company's Vetra Labs, Studio-first: the
 * Labs drive is the Studio drive, under the same id. In order:
 *
 * 1. Gate: a local Studio, a project tied to a company Renown, a `ph login`
 *    there that signs, the Labs that Renown announces, an app DID. Nothing is
 *    asked of any service before the gate passes.
 * 2. The app at the company Renown (`ensureAppRegistered`), as the login.
 * 3. Labs knows the app (`registerApp`) and admits its drive under the Studio
 *    drive's id (`ensurePackageDrive(appDid, studioDriveId)`).
 * 4. The app's DID in the package document (best effort).
 * 5. The Studio switchboard's sync session: approved first
 *    (`syncSessionStatus`, else `syncSessionApproval` at Renown's console:
 *    `approval-pending` with the link), then `publishDrive(LabsDrive.url)`.
 *    A remote the install refused is never retried by the switchboard, so
 *    publishing again after an approval is what retries it.
 * 6. The remote `remote-drive-<driveId>`: `live` only with no dead letters.
 *
 * Every service is called with the login's bearer naming it; the agent's
 * session is never used here. Each step is safe to repeat.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { bearerAudienceOf } from "@renown/sdk/bearer-audience";
import { requireAdminIdentity } from "../auth/owner-rule.js";
import { getLoginBearer, LoginRequiredError, loginStatus, signInHint } from "../auth/login-session.js";
import { readPackageRepository } from "../github-local/package-json.js";
import { readProjectRepository } from "../github-local/project-record.js";
import { ensureAppRegistered, NO_APP_IDENTITY, projectAppDid, type AppRegistrationDeps } from "./app-identity.js";
import type { LabsLookup } from "./find-labs.js";
import { gqlCall } from "./gql.js";
import { currentLabs } from "./labs-state.js";

/** One dead letter of the drive's sync, as the switchboard's inspection lists it. */
export interface DeadLetter {
  documentId: string;
  errorType: string;
  errorMessage: string;
}

/** Where the drive is: its id, and its address at Labs ("Open in Vetra Labs"). */
export interface LabsDriveTarget {
  driveId: string;
  url: string;
  /** The switchboard's remote for it, once published. */
  remoteName?: string;
}

export type LabsDriveState =
  | { state: "not-signed-in"; renownUrl?: string; message: string }
  | { state: "no-labs" }
  | { state: "registering" }
  | { state: "owned-elsewhere"; message: string }
  | ({ state: "approval-pending"; link: string; code?: string; expiresAt?: string } & LabsDriveTarget)
  | ({ state: "connecting" } & Partial<LabsDriveTarget>)
  | ({ state: "live"; lastSyncedAt?: string } & LabsDriveTarget)
  | ({ state: "dead-letters"; count: number; letters?: DeadLetter[] } & LabsDriveTarget)
  | ({ state: "error"; message: string } & Partial<LabsDriveTarget>);

/** The Studio drive and the switchboard that holds it. */
export interface StudioDrive {
  driveId: string;
  /** The switchboard's GraphQL URL (any URL on it). */
  switchboardUrl: string;
}

export interface ConnectDriveDeps {
  /** The Studio drive; undefined while the Cli has no reactor. */
  studio: () => Promise<StudioDrive | undefined>;
  fetch?: typeof fetch;
  /** The company's Labs; the run's lookup by default. */
  labs?: () => Promise<LabsLookup>;
  /** The login's bearer for a host; `getLoginBearer` by default. */
  bearer?: (aud: string) => Promise<string>;
  /** Writes the app's DID into the package document. */
  recordAppDid?: (appDid: string) => Promise<unknown>;
  /** Renown discovery and the GitHub proof `ensureAppRegistered` uses. */
  registration?: Pick<AppRegistrationDeps, "discover" | "github">;
  /** Days the sync approval asks for (30). */
  approvalDays?: number;
  /** A hosted Studio never connects; `requireAdminIdentity()` by default. */
  cloud?: boolean;
  /** Each state the run passes through (`registering`, `connecting`). */
  onProgress?: (state: LabsDriveState) => void;
  env?: Readonly<Record<string, string | undefined>>;
  now?: () => number;
}

/** How long a sync approval link stays open on the switchboard. */
export const APPROVAL_WINDOW_MS = 30 * 60_000;

const SYNC_SESSION_FIELDS = "status label appDid address expirationDate approvalUrl code host";
const SYNC_STATUS = `query SyncSessionStatus { syncSessionStatus { ${SYNC_SESSION_FIELDS} } }`;
const SYNC_APPROVAL = `mutation SyncSessionApproval($host: String!, $days: Int) {
  syncSessionApproval(host: $host, expiresInDays: $days) { ${SYNC_SESSION_FIELDS} }
}`;
const REMOTE_FIELDS = "name collectionId url state lastSyncedAtUtcMs peerSeenAtUtcMs error deadLetters";
const PUBLISH = `mutation PublishDrive($url: String!) { publishDrive(url: $url) { ${REMOTE_FIELDS} } }`;
const REMOTES = `query Remotes { remotes { ${REMOTE_FIELDS} } }`;
const DEAD_LETTERS = `query DeadLetters($name: String!) {
  inspection {
    remotes { remoteName mailboxDepths { deadLetter } }
    deadLetters(remoteName: $name, limit: 5) {
      remoteName
      results { id documentId errorType errorMessage operationCount }
      nextCursor
    }
  }
}`;
const LABS_REGISTER = `mutation RegisterApp($appDid: String!, $package: String!, $project: String!, $repository: String) {
  registerApp(appDid: $appDid, package: $package, project: $project, repository: $repository)
}`;
const LABS_ENSURE_DRIVE = `mutation EnsurePackageDrive($appDid: String!, $driveId: String) {
  ensurePackageDrive(appDid: $appDid, driveId: $driveId) { appDid driveId slug url admitted }
}`;

type SyncSession = {
  status: string;
  approvalUrl: string | null;
  code: string | null;
  expirationDate: string | null;
};
type Remote = {
  name: string;
  url: string | null;
  state: string;
  lastSyncedAtUtcMs: string | null;
  error: string | null;
  deadLetters: number;
};
type LabsDrive = { appDid: string; driveId: string; slug: string | null; url: string; admitted: boolean };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The project's package name, from its package.json. */
function packageNameOf(workdir: string): string | undefined {
  try {
    const name = (JSON.parse(readFileSync(path.join(workdir, "package.json"), "utf8")) as { name?: unknown }).name;
    return typeof name === "string" && name.trim() ? name.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** The image registry project Labs files the app under: the package name, `@` dropped, `/` → `-`. */
export function labsProjectOf(packageName: string): string {
  return packageName.replace(/^@/, "").replace(/\//g, "-");
}

/** What Labs is called with, and what it is called as. */
interface Session {
  workdir: string;
  deps: ConnectDriveDeps;
  bearer: (aud: string) => Promise<string>;
  fetchFn?: typeof fetch;
}

function sessionOf(workdir: string, deps: ConnectDriveDeps): Session {
  return {
    workdir,
    deps,
    bearer: deps.bearer ?? ((aud) => getLoginBearer(workdir, { aud, env: deps.env })),
    fetchFn: deps.fetch,
  };
}

async function callAt<T>(s: Session, url: string, query: string, variables: Record<string, unknown> = {}) {
  return gqlCall<T>({
    url,
    query,
    variables,
    bearer: await s.bearer(bearerAudienceOf(url) ?? url),
    fetch: s.fetchFn,
  });
}

const reactorApi = (switchboardUrl: string) => `${new URL(switchboardUrl).origin}/graphql/r`;
const inspectionApi = (switchboardUrl: string) => `${new URL(switchboardUrl).origin}/graphql/inspection`;

/**
 * Connects the Studio drive to the company's Labs, from wherever it stands;
 * see the module comment. Never throws: a failure is a state.
 */
export async function connectLabsDrive(workdir: string, deps: ConnectDriveDeps): Promise<LabsDriveState> {
  try {
    return await connect(workdir, deps);
  } catch (error) {
    return failed(error);
  }
}

/** A failure as the tab shows it: a login that stopped signing asks for `ph login` again. */
export function failed(error: unknown, target?: LabsDriveTarget): LabsDriveState {
  if (error instanceof LoginRequiredError) {
    return { state: "not-signed-in", ...(error.renownUrl ? { renownUrl: error.renownUrl } : {}), message: error.message };
  }
  return { state: "error", message: messageOf(error), ...target };
}

/**
 * Whether the gate lets Studio connect: `ready` with the login and the Labs,
 * or the state the tab shows instead. Reads files and the run's lookup only.
 */
export async function connectGate(
  workdir: string,
  deps: Pick<ConnectDriveDeps, "cloud" | "labs" | "env">,
): Promise<
  | { ready: true; renownUrl: string; caller: { address: string; chainId: number }; labs: string }
  | { ready: false; state: LabsDriveState }
> {
  if (deps.cloud ?? requireAdminIdentity()) return { ready: false, state: { state: "no-labs" } };
  const login = loginStatus(workdir, deps.env);
  if (!login.renownUrl) return { ready: false, state: { state: "no-labs" } };
  const labs = await (deps.labs ?? (() => currentLabs(workdir)))();
  if (labs.kind !== "found") return { ready: false, state: { state: "no-labs" } };
  if (login.state !== "ok" || !login.login) {
    return {
      ready: false,
      state: { state: "not-signed-in", renownUrl: login.renownUrl, message: signInHint(login.renownUrl) },
    };
  }
  if (!projectAppDid(workdir)) return { ready: false, state: { state: "error", message: NO_APP_IDENTITY } };
  return {
    ready: true,
    renownUrl: login.renownUrl,
    caller: { address: login.login.address, chainId: login.login.chainId },
    labs: labs.labs,
  };
}

async function connect(workdir: string, deps: ConnectDriveDeps): Promise<LabsDriveState> {
  const gate = await connectGate(workdir, deps);
  if (!gate.ready) return gate.state;
  const studio = await deps.studio();
  if (!studio) return { state: "error", message: "Studio's drive cannot be reached yet." };

  const s = sessionOf(workdir, deps);
  deps.onProgress?.({ state: "registering" });
  const registered = await ensureAppRegistered(workdir, {
    renownUrl: gate.renownUrl,
    caller: gate.caller,
    bearer: s.bearer,
    fetch: deps.fetch,
    ...deps.registration,
  });
  if (registered.kind === "owned-elsewhere") return { state: "owned-elsewhere", message: registered.message };
  if (registered.kind !== "registered") return { state: "error", message: registered.message };
  const appDid = registered.appDid;
  await deps.recordAppDid?.(appDid).catch(() => undefined);

  deps.onProgress?.({ state: "connecting" });
  const packageName = packageNameOf(workdir);
  if (!packageName) return { state: "error", message: "The project's package.json has no name: Vetra Labs files the app by it." };
  const labsApi = new URL("/graphql", gate.labs).toString();
  const repo = readProjectRepository(workdir) ?? readPackageRepository(workdir);
  await callAt(s, labsApi, LABS_REGISTER, {
    appDid,
    package: packageName,
    project: labsProjectOf(packageName),
    repository: repo ? `${repo.owner}/${repo.name}` : null,
  });
  const { ensurePackageDrive: drive } = await callAt<{ ensurePackageDrive: LabsDrive }>(s, labsApi, LABS_ENSURE_DRIVE, {
    appDid,
    driveId: studio.driveId,
  });
  if (drive.driveId !== studio.driveId) {
    return {
      state: "error",
      message: `Vetra Labs holds drive ${drive.driveId} for this app; this Studio's drive is ${studio.driveId}. Joining it from Studio is not built yet.`,
    };
  }
  return advanceSync(workdir, { driveId: drive.driveId, url: drive.url }, studio, deps, { startApproval: true });
}

/**
 * The sync's next step for a drive Labs admitted: the approval when the
 * switchboard's sync session has none (`startApproval`: ask for one, else say
 * it ended), the publish once it has one, then the remote's state.
 */
export async function advanceSync(
  workdir: string,
  target: LabsDriveTarget,
  studio: StudioDrive,
  deps: ConnectDriveDeps,
  o: { startApproval: boolean; approvalStartedAt?: number },
): Promise<LabsDriveState> {
  const s = sessionOf(workdir, deps);
  const api = reactorApi(studio.switchboardUrl);
  const { syncSessionStatus: status } = await callAt<{ syncSessionStatus: SyncSession }>(s, api, SYNC_STATUS);
  if (status.status === "no-app-identity") return { state: "error", message: NO_APP_IDENTITY, ...target };
  if (status.status !== "approved") {
    let asked = status;
    if (status.status !== "pending") {
      if (!o.startApproval) {
        return {
          state: "error",
          message: "The sync approval at Renown was not given in time. Connect again for a new link.",
          ...target,
        };
      }
      asked = (
        await callAt<{ syncSessionApproval: SyncSession }>(s, api, SYNC_APPROVAL, {
          host: new URL(target.url).origin,
          days: deps.approvalDays ?? 30,
        })
      ).syncSessionApproval;
      if (asked.status === "no-app-identity") return { state: "error", message: NO_APP_IDENTITY, ...target };
    }
    if (asked.status !== "approved") {
      if (!asked.approvalUrl) {
        return { state: "error", message: `The sync session is ${asked.status}, and Renown gave no link to approve it.`, ...target };
      }
      const startedAt = o.approvalStartedAt ?? (deps.now ?? Date.now)();
      return {
        state: "approval-pending",
        link: asked.approvalUrl,
        ...(asked.code ? { code: asked.code } : {}),
        expiresAt: new Date(startedAt + APPROVAL_WINDOW_MS).toISOString(),
        ...target,
      };
    }
  }
  const { publishDrive: remote } = await callAt<{ publishDrive: Remote }>(s, api, PUBLISH, { url: target.url });
  return stateOfRemote({ ...target, remoteName: remote.name }, remote, studio, s);
}

/** The drive's sync as the switchboard's remotes say, read again. */
export async function readSync(
  workdir: string,
  target: LabsDriveTarget,
  studio: StudioDrive,
  deps: ConnectDriveDeps,
): Promise<LabsDriveState> {
  const s = sessionOf(workdir, deps);
  const name = target.remoteName ?? `remote-drive-${target.driveId}`;
  const { remotes } = await callAt<{ remotes: Remote[] }>(s, reactorApi(studio.switchboardUrl), REMOTES);
  const remote = remotes.find((r) => r.name === name);
  if (!remote) return { state: "connecting", ...target };
  return stateOfRemote({ ...target, remoteName: name }, remote, studio, s);
}

async function stateOfRemote(
  target: LabsDriveTarget,
  remote: Remote,
  studio: StudioDrive,
  s: Session,
): Promise<LabsDriveState> {
  if (remote.state === "refused") {
    return {
      state: "error",
      message: remote.error
        ? `Vetra Labs refused the sync: ${remote.error}`
        : "Vetra Labs refused the sync: the approval ended, or you are not a member there.",
      ...target,
    };
  }
  if (remote.state === "error") {
    return { state: "error", message: remote.error ?? "Vetra Labs cannot be reached.", ...target };
  }
  if (remote.deadLetters > 0) {
    return { state: "dead-letters", count: remote.deadLetters, ...target, ...(await letters(target, studio, s)) };
  }
  if (remote.state === "live") {
    const at = Number(remote.lastSyncedAtUtcMs);
    return {
      state: "live",
      ...target,
      ...(remote.lastSyncedAtUtcMs && Number.isFinite(at) ? { lastSyncedAt: new Date(at).toISOString() } : {}),
    };
  }
  return { state: "connecting", ...target };
}

/** The first dead letters, for the tab; none when inspection does not answer. */
async function letters(target: LabsDriveTarget, studio: StudioDrive, s: Session): Promise<{ letters?: DeadLetter[] }> {
  try {
    const { inspection } = await callAt<{
      inspection: { deadLetters: { results: DeadLetter[] } };
    }>(s, inspectionApi(studio.switchboardUrl), DEAD_LETTERS, { name: target.remoteName });
    return {
      letters: inspection.deadLetters.results.map(({ documentId, errorType, errorMessage }) => ({
        documentId,
        errorType,
        errorMessage,
      })),
    };
  } catch {
    return {};
  }
}
