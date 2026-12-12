/**
 * The Studio drive's connection to Vetra Labs for one Studio run: what
 * `GET /labs` shows (`drive`), what `POST /labs/connect` runs, and what the
 * `labs-drive` trigger moves along on each tick. Network calls run off the
 * tick, one run at a time; a request only reads the state it holds.
 *
 * - Connects once per start when the gate opens, and again when the login at
 *   the company Renown changes.
 * - While an approval waits, asks the switchboard every 2.5 s whether it was
 *   given, and publishes once it was (an ended link is not renewed by itself).
 * - While the tab is open (it asked within 15 s), reads the remote again every
 *   10 s.
 */
import { loginStatus } from "../auth/login-session.js";
import {
  advanceSync,
  connectGate,
  connectLabsDrive,
  failed,
  readSync,
  type ConnectDriveDeps,
  type LabsDriveState,
  type LabsDriveTarget,
} from "./connect-drive.js";

export const APPROVAL_POLL_MS = 2500;
export const REMOTES_POLL_MS = 10_000;
/** The tab counts as open this long after it last asked. */
export const TAB_OPEN_MS = 15_000;

const TARGETED = new Set<LabsDriveState["state"]>(["approval-pending", "connecting", "live", "dead-letters", "error"]);

/** The drive and its address when the state names them. */
function targetOf(state: LabsDriveState): LabsDriveTarget | undefined {
  if (!TARGETED.has(state.state)) return undefined;
  const t = state as Partial<LabsDriveTarget>;
  return t.driveId && t.url ? { driveId: t.driveId, url: t.url, ...(t.remoteName ? { remoteName: t.remoteName } : {}) } : undefined;
}

export class LabsDriveConnection {
  private current: LabsDriveState = { state: "no-labs" };
  private running: Promise<LabsDriveState> | undefined;
  private loginKey: string | undefined;
  private started = false;
  private checkedAt = 0;
  private seenAt = Number.NEGATIVE_INFINITY;
  private approvalStartedAt: number | undefined;

  constructor(
    private readonly workdir: string,
    private readonly deps: ConnectDriveDeps,
  ) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** What `GET /labs` shows; marks the tab open. */
  state(): LabsDriveState {
    this.seenAt = this.now();
    return this.current;
  }

  /** The state as it stands, without counting as the tab asking. */
  get latest(): LabsDriveState {
    return this.current;
  }

  /** `POST /labs/connect`: connects now (or joins the run under way) and answers its end. */
  connect(): Promise<LabsDriveState> {
    return this.run(() =>
      connectLabsDrive(this.workdir, {
        ...this.deps,
        onProgress: (state) => {
          this.current = state;
        },
      }),
    );
  }

  /** One step of the trigger; resolves once the work it started is done. */
  async tick(): Promise<void> {
    if (this.running) return;
    const login = loginStatus(this.workdir, this.deps.env);
    const key = `${login.state}:${login.login?.address ?? ""}:${login.login?.credentialId ?? ""}:${login.login?.expiresAt ?? ""}`;
    const changed = this.loginKey !== undefined && this.loginKey !== key;
    this.loginKey = key;
    if (!this.started || changed) {
      const gate = await connectGate(this.workdir, this.deps);
      if (!gate.ready) {
        this.current = gate.state;
        // A login made later opens the gate: connect then.
        return;
      }
      this.started = true;
      await this.connect();
      return;
    }
    const target = targetOf(this.current);
    if (!target) return;
    const now = this.now();
    if (this.current.state === "approval-pending") {
      if (now - this.checkedAt < APPROVAL_POLL_MS) return;
      this.checkedAt = now;
      await this.step((studio) =>
        advanceSync(this.workdir, target, studio, this.deps, {
          startApproval: false,
          approvalStartedAt: this.approvalStartedAt,
        }),
      );
      return;
    }
    if (now - this.seenAt > TAB_OPEN_MS || now - this.checkedAt < REMOTES_POLL_MS) return;
    // A refusal or a failure stays until Connect: only a remote that syncs is read again.
    if (this.current.state === "error" && !(this.current as { remoteName?: string }).remoteName) return;
    this.checkedAt = now;
    await this.step((studio) => readSync(this.workdir, target, studio, this.deps));
  }

  private async step(next: (studio: { driveId: string; switchboardUrl: string }) => Promise<LabsDriveState>) {
    await this.run(async () => {
      const target = targetOf(this.current);
      try {
        const studio = await this.deps.studio();
        if (!studio) return this.current;
        return await next(studio);
      } catch (error) {
        return failed(error, target);
      }
    });
  }

  private run(work: () => Promise<LabsDriveState>): Promise<LabsDriveState> {
    if (this.running) return this.running;
    const before = this.current.state;
    const running = work().then((state) => {
      if (state.state === "approval-pending" && before !== "approval-pending") this.approvalStartedAt = this.now();
      if (state.state !== "approval-pending") this.approvalStartedAt = undefined;
      this.current = state;
      this.checkedAt = this.now();
      return state;
    });
    this.running = running;
    void running.finally(() => {
      if (this.running === running) this.running = undefined;
    }).catch(() => undefined);
    return running;
  }
}

const connections = new Map<string, LabsDriveConnection>();

/** The run's connection for `workdir`, made by the `labs-drive` trigger. */
export function labsDriveConnection(workdir: string): LabsDriveConnection | undefined {
  return connections.get(workdir);
}

/** Keeps the run's connection for `workdir` (the trigger's setup). */
export function setLabsDriveConnection(workdir: string, connection: LabsDriveConnection | undefined): void {
  if (connection) connections.set(workdir, connection);
  else connections.delete(workdir);
}
