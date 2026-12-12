/**
 * Studio connects its drive to the company's Vetra Labs, Studio-first: the
 * Labs drive is the Studio drive, under the same id. In order:
 *
 * 1. Gate: a local Studio, a project tied to a company Renown, the Labs that
 *    Renown announces, a `ph login` there that signs, an app DID. Nothing is
 *    asked of any service before the gate passes.
 * 2. The app at the company Renown (`ensureAppRegistered`), as the login.
 * 3. Labs knows the app (`registerApp`) and admits its drive under the Studio
 *    drive's id (`ensurePackageDrive(appDid, studioDriveId)`; Labs refuses a
 *    second drive for an app).
 * 4. The app's DID in the package document (best effort).
 * 5. The Studio switchboard's sync session: approved first
 *    (`syncSessionStatus`, else `syncSessionApproval` at Renown's console:
 *    `approval-pending` with the link), then `publishDrive(LabsDrive.url)`.
 *    A remote the install refused is never retried by the switchboard, so
 *    publishing again after an approval is what retries it; a remote refused
 *    once the approval ended asks for the approval again.
 * 6. The remote `remote-drive-<driveId>`: `live` only with no dead letters.
 *
 * Every service is called with the login's bearer naming it; the agent's
 * session is never used here. Each step is safe to repeat. A failure is a
 * state in plain words; what a service said rides along in `detail`.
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
import { gqlCall, GqlCallError } from "./gql.js";
import { currentLabs } from "./labs-state.js";
import { companyRenownOf } from "./project-renown.js";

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

/** An approval Renown's console cannot renew yet; it ends at `endsAt`. */
export interface SyncRenewal {
  endsAt?: string;
}

type Synced = LabsDriveTarget & { renewal?: SyncRenewal };

/** `detail`: what a service said, verbatim; the tab shows it folded away. */
export type LabsDriveState =
  | { state: "not-signed-in"; renownUrl?: string; message: string }
  | { state: "no-labs" }
  | { state: "registering" }
  | { state: "owned-elsewhere"; message: string; detail?: string }
  | ({
      state: "approval-pending";
      link: string;
      code?: string;
      /** The last approval ended or was withdrawn: this one asks again. */
      again?: boolean;
      /** Why Renown's answer to this link was not kept (it still waits). */
      detail?: string;
    } & LabsDriveTarget)
  | ({ state: "connecting" } & Partial<Synced>)
  | ({ state: "live"; lastSyncedAt?: string } & Synced)
  | ({ state: "dead-letters"; count: number; letters?: DeadLetter[] } & Synced)
  | ({ state: "error"; message: string; detail?: string } & Partial<LabsDriveTarget>);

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
  /** Looks the company's Labs up again; `refreshLabs` by default (`labs-drive.ts`). */
  refreshLabs?: () => Promise<LabsLookup>;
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

/** A failure in the tab's words; what the service said, verbatim, in `detail`. */
export class LabsDriveError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = "LabsDriveError";
  }
}

export const CANNOT_CONNECT = "Studio could not connect this drive to Vetra Labs.";
export const OLDER_SYNC = "Studio's sync service is older than this Studio; it needs Powerhouse 6.4.0-next.15 or later.";
export const OLDER_LABS = "Your company's Vetra Labs is older than this Studio: it does not take a drive from Studio yet.";
export const OLDER_RENOWN = "Your company's Renown is older than this Studio: it does not register this app yet.";
export const OWNED_ELSEWHERE = "Someone else registered this app at your company's Renown.";
export const ANOTHER_DRIVE = "Vetra Labs already holds another drive for this app; this Studio's drive cannot take its place.";
export const NO_PROJECT_NAME = "This project has no name in its manifest: Vetra Labs files the app by it.";
export const LABS_REFUSED_SYNC = "Vetra Labs refused the sync of this drive.";
export const LABS_SYNC_UNREACHABLE = "Vetra Labs cannot be reached for the sync.";

/** What Renown's owner fields say to a login made before Renown labelled it `ph`. */
export function loginPredates(renownUrl: string | undefined): string {
  return `Your login predates the current Renown; run \`ph login --renown-url ${renownUrl ?? "<company Renown>"}\` again.`;
}

/** Why a waiting approval stopped, by the sync session's status. */
export function approvalStopped(status: string): string {
  switch (status) {
    case "expired":
      return "The sync's approval at Renown has ended. Connect to ask for a new one.";
    case "withdrawn":
      return "The sync's approval was withdrawn on this computer. Connect to ask Renown for a new one.";
    case "error":
      return "Renown approved the sync, but Studio could not keep the approval. Connect to ask for a new one.";
    default:
      return "The sync approval at Renown was not given in time. Connect again for a new link.";
  }
}

/** The services the flow calls. */
type Service = "renown" | "labs" | "sync";

const SERVICE: Record<Service, { refused: string; unreachable: string; older: string }> = {
  renown: {
    refused: "Your company's Renown refused this step.",
    unreachable: "Your company's Renown cannot be reached.",
    older: OLDER_RENOWN,
  },
  labs: { refused: "Vetra Labs refused this step.", unreachable: "Vetra Labs cannot be reached.", older: OLDER_LABS },
  sync: {
    refused: "Studio's sync service refused this step.",
    unreachable: "Studio's sync service cannot be reached.",
    older: OLDER_SYNC,
  },
};

const SYNC_SESSION_FIELDS = "status label appDid address expirationDate approvalUrl code host reason renewal";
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
  reason?: string | null;
  renewal?: string | null;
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

/** A GraphQL refusal of a field or argument the service does not have: an older service. */
function isOlderSchema(error: GqlCallError): boolean {
  return (
    error.code === "GRAPHQL_VALIDATION_FAILED" ||
    /Cannot query field "[^"]*" on type|Unknown argument "[^"]*" on field/.test(error.message)
  );
}

/** Renown's owner fields refusing a login whose credential is not its `ph` one. */
function isRenownSessionRequired(error: GqlCallError): boolean {
  return error.code === "FORBIDDEN" && /RENOWN_SESSION_REQUIRED|cannot administer your apps/.test(error.message);
}

/**
 * `error`, from a call to `service`, in the tab's words: the service's text
 * goes to `detail`. A missing login stays itself (`not-signed-in`).
 */
export function plainFailure(error: unknown, service: Service, renownUrl?: string): Error {
  if (error instanceof LoginRequiredError || error instanceof LabsDriveError) return error;
  const detail = messageOf(error);
  if (!(error instanceof GqlCallError)) return new LabsDriveError(CANNOT_CONNECT, detail);
  if (isRenownSessionRequired(error)) return new LabsDriveError(loginPredates(renownUrl), detail);
  if (isOlderSchema(error)) return new LabsDriveError(SERVICE[service].older, detail);
  if (service === "labs" && /a drive is set once/.test(error.message)) return new LabsDriveError(ANOTHER_DRIVE, detail);
  if (error.status === undefined) return new LabsDriveError(SERVICE[service].unreachable, detail);
  return new LabsDriveError(SERVICE[service].refused, detail);
}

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

/** What the services are called with, and as whom. */
interface Session {
  bearer: (aud: string) => Promise<string>;
  fetchFn?: typeof fetch;
  /** The company Renown, for the words of a login it refuses. */
  renownUrl?: string;
}

function sessionOf(workdir: string, deps: ConnectDriveDeps, renownUrl = companyRenownOf(workdir)): Session {
  return {
    bearer: deps.bearer ?? ((aud) => getLoginBearer(workdir, { aud, env: deps.env })),
    fetchFn: deps.fetch,
    ...(renownUrl ? { renownUrl } : {}),
  };
}

/** One call to `service`; a refusal comes back in plain words ({@link plainFailure}). */
async function callAt<T>(s: Session, service: Service, url: string, query: string, variables: Record<string, unknown> = {}) {
  const bearer = await s.bearer(bearerAudienceOf(url) ?? url);
  try {
    return await gqlCall<T>({ url, query, variables, bearer, fetch: s.fetchFn });
  } catch (error) {
    throw plainFailure(error, service, s.renownUrl);
  }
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
  const plain = error instanceof LabsDriveError ? error : new LabsDriveError(CANNOT_CONNECT, messageOf(error));
  return { state: "error", message: plain.message, ...(plain.detail ? { detail: plain.detail } : {}), ...target };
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

  const s = sessionOf(workdir, deps, gate.renownUrl);
  deps.onProgress?.({ state: "registering" });
  const registered = await ensureAppRegistered(workdir, {
    renownUrl: gate.renownUrl,
    caller: gate.caller,
    bearer: s.bearer,
    fetch: deps.fetch,
    ...deps.registration,
  });
  if (registered.kind === "owned-elsewhere") {
    return { state: "owned-elsewhere", message: OWNED_ELSEWHERE, detail: registered.message };
  }
  if (registered.kind === "no-app-identity") return { state: "error", message: registered.message };
  if (registered.kind === "error") {
    return failed(
      registered.cause === undefined
        ? new LabsDriveError(registered.message)
        : plainFailure(registered.cause, "renown", gate.renownUrl),
    );
  }
  const appDid = registered.appDid;
  await deps.recordAppDid?.(appDid).catch(() => undefined);

  deps.onProgress?.({ state: "connecting" });
  const packageName = packageNameOf(workdir);
  if (!packageName) return { state: "error", message: NO_PROJECT_NAME };
  const labsApi = new URL("/graphql", gate.labs).toString();
  const repo = readProjectRepository(workdir) ?? readPackageRepository(workdir);
  await callAt(s, "labs", labsApi, LABS_REGISTER, {
    appDid,
    package: packageName,
    project: labsProjectOf(packageName),
    repository: repo ? `${repo.owner}/${repo.name}` : null,
  });
  const { ensurePackageDrive: drive } = await callAt<{ ensurePackageDrive: LabsDrive }>(
    s,
    "labs",
    labsApi,
    LABS_ENSURE_DRIVE,
    { appDid, driveId: studio.driveId },
  );
  return advanceSync(workdir, { driveId: drive.driveId, url: drive.url }, studio, deps, { startApproval: true });
}

/** The switchboard's sync session; a read with a side effect (it collects a landed approval). */
async function syncStatus(s: Session, api: string): Promise<SyncSession> {
  return (await callAt<{ syncSessionStatus: SyncSession }>(s, "sync", api, SYNC_STATUS)).syncSessionStatus;
}

/** `renewal` when the console handed back the approval held instead of a new one. */
function renewalOf(session: SyncSession): { renewal?: SyncRenewal } {
  if (session.status !== "approved" || !session.renewal) return {};
  return { renewal: session.expirationDate ? { endsAt: session.expirationDate } : {} };
}

/** The state of an approval that waits at Renown's console. */
function approvalPending(session: SyncSession, target: LabsDriveTarget, again: boolean): LabsDriveState {
  if (!session.approvalUrl) {
    return {
      state: "error",
      message: "Renown gave no link to approve the sync. Connect again for a new one.",
      detail: `The sync session is ${session.status}${session.reason ? `: ${session.reason}` : "."}`,
      ...target,
    };
  }
  return {
    state: "approval-pending",
    link: session.approvalUrl,
    ...(session.code ? { code: session.code } : {}),
    ...(again ? { again: true } : {}),
    ...(session.reason ? { detail: session.reason } : {}),
    ...target,
  };
}

/**
 * The sync's next step for a drive Labs admitted: the approval when the
 * switchboard's sync session has none (`startApproval`: ask for one, else say
 * why the waiting one stopped), the publish once it has one, then the
 * remote's state. `again`: the approval is asked again after one ended.
 */
export async function advanceSync(
  workdir: string,
  target: LabsDriveTarget,
  studio: StudioDrive,
  deps: ConnectDriveDeps,
  o: { startApproval: boolean; again?: boolean },
): Promise<LabsDriveState> {
  const s = sessionOf(workdir, deps);
  const api = reactorApi(studio.switchboardUrl);
  const status = await syncStatus(s, api);
  if (status.status === "no-app-identity") return { state: "error", message: NO_APP_IDENTITY, ...target };
  let session = status;
  if (status.status !== "approved") {
    if (status.status !== "pending") {
      if (!o.startApproval) {
        return {
          state: "error",
          message: approvalStopped(status.status),
          ...(status.reason ? { detail: status.reason } : {}),
          ...target,
        };
      }
      session = (
        await callAt<{ syncSessionApproval: SyncSession }>(s, "sync", api, SYNC_APPROVAL, {
          host: new URL(target.url).origin,
          days: deps.approvalDays ?? 30,
        })
      ).syncSessionApproval;
      if (session.status === "no-app-identity") return { state: "error", message: NO_APP_IDENTITY, ...target };
    }
    if (session.status !== "approved") return approvalPending(session, target, o.again === true);
  }
  const { publishDrive: remote } = await callAt<{ publishDrive: Remote }>(s, "sync", api, PUBLISH, { url: target.url });
  return stateOfRemote({ ...target, remoteName: remote.name }, remote, session, studio, s);
}

/**
 * The drive's sync as the switchboard's remotes say, read again. A remote
 * Labs refused while the approval is gone (ended, withdrawn) asks for the
 * approval again instead of staying refused.
 */
export async function readSync(
  workdir: string,
  target: LabsDriveTarget,
  studio: StudioDrive,
  deps: ConnectDriveDeps,
): Promise<LabsDriveState> {
  const s = sessionOf(workdir, deps);
  const api = reactorApi(studio.switchboardUrl);
  const session = await syncStatus(s, api);
  const name = target.remoteName ?? `remote-drive-${target.driveId}`;
  const { remotes } = await callAt<{ remotes: Remote[] }>(s, "sync", api, REMOTES);
  const remote = remotes.find((r) => r.name === name);
  if (remote?.state === "refused" && session.status !== "approved") {
    return advanceSync(workdir, target, studio, deps, { startApproval: true, again: true });
  }
  if (!remote) return { state: "connecting", ...target, ...renewalOf(session) };
  return stateOfRemote({ ...target, remoteName: name }, remote, session, studio, s);
}

async function stateOfRemote(
  target: LabsDriveTarget,
  remote: Remote,
  session: SyncSession,
  studio: StudioDrive,
  s: Session,
): Promise<LabsDriveState> {
  const detail = remote.error ? { detail: remote.error } : {};
  if (remote.state === "refused") return { state: "error", message: LABS_REFUSED_SYNC, ...detail, ...target };
  if (remote.state === "error") return { state: "error", message: LABS_SYNC_UNREACHABLE, ...detail, ...target };
  const renewal = renewalOf(session);
  if (remote.deadLetters > 0) {
    return {
      state: "dead-letters",
      count: remote.deadLetters,
      ...target,
      ...renewal,
      ...(await letters(target, studio, s)),
    };
  }
  if (remote.state === "live") {
    const at = Number(remote.lastSyncedAtUtcMs);
    return {
      state: "live",
      ...target,
      ...renewal,
      ...(remote.lastSyncedAtUtcMs && Number.isFinite(at) ? { lastSyncedAt: new Date(at).toISOString() } : {}),
    };
  }
  return { state: "connecting", ...target, ...renewal };
}

/** The first dead letters, for the tab; none when inspection does not answer. */
async function letters(target: LabsDriveTarget, studio: StudioDrive, s: Session): Promise<{ letters?: DeadLetter[] }> {
  try {
    const { inspection } = await callAt<{
      inspection: { deadLetters: { results: DeadLetter[] } };
    }>(s, "sync", inspectionApi(studio.switchboardUrl), DEAD_LETTERS, { name: target.remoteName });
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
