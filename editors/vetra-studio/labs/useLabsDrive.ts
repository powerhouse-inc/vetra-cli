/**
 * Where the Studio drive's connection to the company's Vetra Labs stands
 * (`GET /labs`, owner-only), read every 2 s until the Cli answers and while
 * there is a Labs to connect to: the Cli reads the sync again only while the
 * tab asks. A read that fails keeps the last answer and reads again, every
 * 10 s after three failures in a row. While no Labs is found yet, it reads as
 * often as the Cli looks again (a minute while the company's Renown cannot be
 * reached, ten while it announces none or several). `connect` asks the Cli
 * to connect now (`POST /labs/connect`).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  connectLabsDrive,
  fetchLabs,
  type LabsDriveState,
  type LabsInfo,
} from "../hooks/preview-server-client.js";

export const POLL_MS = 2000;
/** The cadence after {@link SLOW_AFTER} failed reads in a row. */
export const SLOW_POLL_MS = 10_000;
export const SLOW_AFTER = 3;
/** While the company's Renown cannot be reached (the Cli looks again each minute). */
export const LOOKUP_POLL_MS = 60_000;
/** While the company's Renown announces no Labs, or several. */
export const RECHECK_POLL_MS = 10 * 60_000;

export interface LabsDriveView {
  info: LabsInfo | null;
  drive: LabsDriveState | null;
  /** The drive in Vetra Labs once Labs admitted it, else the Labs itself. */
  labsUrl?: string;
  /** Connect's refusal, in plain words. */
  error: string | null;
  /** The last read got no answer from Studio; reading goes on. */
  waiting: boolean;
  busy: boolean;
  connect: () => void;
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** The drive's address at Labs, when the state names it. */
function driveUrlOf(drive: LabsDriveState | null): string | undefined {
  const url = (drive as { url?: unknown } | null)?.url;
  return typeof url === "string" && url ? url : undefined;
}

/** The cadence for the last answer; undefined when there is nothing to read for. */
function cadence(
  info: LabsInfo | null,
  drive: LabsDriveState | null,
): number | undefined {
  if (!drive || drive.state !== "no-labs") return POLL_MS;
  if (info?.kind === "unreachable") return LOOKUP_POLL_MS;
  if (info?.kind === "several") return RECHECK_POLL_MS;
  if (info?.kind === "none" && info.reason === "no-labs") {
    return RECHECK_POLL_MS;
  }
  return undefined;
}

/** How long until the next read; undefined when there is nothing to read for. */
export function nextReadIn(
  info: LabsInfo | null,
  drive: LabsDriveState | null,
  failures: number,
): number | undefined {
  const wait = cadence(info, drive);
  if (wait === undefined) return undefined;
  return failures >= SLOW_AFTER ? Math.max(wait, SLOW_POLL_MS) : wait;
}

/** `enabled: false` asks nothing (a Studio without a local API). */
export function useLabsDrive(opts: { enabled?: boolean } = {}): LabsDriveView {
  const enabled = opts.enabled ?? true;
  const [info, setInfo] = useState<LabsInfo | null>(null);
  const [drive, setDrive] = useState<LabsDriveState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState(0);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Counts the answers, failed ones too: each one arms the next read.
  const [answers, setAnswers] = useState(0);
  const refresh = useCallback(async () => {
    try {
      const next = await fetchLabs();
      if (!alive.current) return;
      setInfo(next);
      setDrive(next.drive);
      setFailures(0);
    } catch {
      if (alive.current) setFailures((n) => n + 1);
    } finally {
      if (alive.current) setAnswers((n) => n + 1);
    }
  }, []);

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  const wait = enabled ? nextReadIn(info, drive, failures) : undefined;
  useEffect(() => {
    if (wait === undefined) return;
    const timer = setTimeout(() => void refresh(), wait);
    return () => clearTimeout(timer);
  }, [wait, answers, refresh]);

  const connect = useCallback(() => {
    setBusy(true);
    setError(null);
    connectLabsDrive()
      .then((next) => alive.current && setDrive(next))
      .catch((e: unknown) => alive.current && setError(messageOf(e)))
      .finally(() => alive.current && setBusy(false));
  }, []);

  const labsUrl =
    driveUrlOf(drive) ?? (info?.kind === "found" ? info.labs : undefined);
  return {
    info,
    drive,
    labsUrl,
    error,
    waiting: failures > 0,
    busy,
    connect,
  };
}
