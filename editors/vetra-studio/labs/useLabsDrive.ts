/**
 * Where the Studio drive's connection to the company's Vetra Labs stands
 * (`GET /labs`, owner-only), read every 2 s while there is a Labs to connect
 * to: the Cli reads the sync again only while the tab asks. `connect` asks
 * the Cli to connect now (`POST /labs/connect`).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  connectLabsDrive,
  fetchLabs,
  type LabsDriveState,
  type LabsInfo,
} from "../hooks/preview-server-client.js";

export const POLL_MS = 2000;

export interface LabsDriveView {
  info: LabsInfo | null;
  drive: LabsDriveState | null;
  /** The drive in Vetra Labs once Labs admitted it, else the Labs itself. */
  labsUrl?: string;
  error: string | null;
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

/** `enabled: false` asks nothing (a Studio without a local API). */
export function useLabsDrive(opts: { enabled?: boolean } = {}): LabsDriveView {
  const enabled = opts.enabled ?? true;
  const [info, setInfo] = useState<LabsInfo | null>(null);
  const [drive, setDrive] = useState<LabsDriveState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Counts the answers, failed ones too: a failed read does not stop the next.
  const [answers, setAnswers] = useState(0);
  const refresh = useCallback(async () => {
    try {
      const next = await fetchLabs();
      if (!alive.current) return;
      setInfo(next);
      setDrive(next.drive);
      setError(null);
    } catch (e) {
      if (alive.current) setError(messageOf(e));
    } finally {
      if (alive.current) setAnswers((n) => n + 1);
    }
  }, []);

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  // Read again while a Labs is there to connect to.
  const watching = enabled && drive !== null && drive.state !== "no-labs";
  useEffect(() => {
    if (!watching) return;
    const timer = setTimeout(() => void refresh(), POLL_MS);
    return () => clearTimeout(timer);
  }, [watching, answers, refresh]);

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
  return { info, drive, labsUrl, error, busy, connect };
}
