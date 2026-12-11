/**
 * Settings → GitHub of a local Studio: the connection's state from the
 * daemon (`/github*`), polled every 2 s while GitHub waits for the code, and
 * the accounts where the app is installed, read again every 2 s for up to 2
 * minutes after the install page was opened.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelGithubConnect,
  chooseGithubRepository,
  disconnectGithub,
  fetchGithubAccounts,
  fetchGithubState,
  pushToGithub,
  startGithubConnect,
  type GithubAccounts,
  type GithubLocalState,
} from "../hooks/preview-server-client.js";

const POLL_MS = 2000;
const INSTALL_WAIT_MS = 120_000;

export interface LocalGithubView {
  state: GithubLocalState | null;
  accounts: GithubAccounts | null;
  error: string | null;
  busy: boolean;
  connect: () => void;
  cancel: () => void;
  disconnect: () => void;
  create: (owner: string) => void;
  useOrigin: () => void;
  push: () => void;
  openInstall: () => void;
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** `enabled: false` asks nothing (a view that reads a shared connection instead). */
export function useLocalGithub(
  opts: { enabled?: boolean } = {},
): LocalGithubView {
  const enabled = opts.enabled ?? true;
  const [state, setState] = useState<GithubLocalState | null>(null);
  const [accounts, setAccounts] = useState<GithubAccounts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const installUntil = useRef(0);
  // Bumped when the install page is opened: the accounts are read again from then on.
  const [installWaits, setInstallWaits] = useState(0);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Counts the answers to `refresh`, failed ones too: the wait for the code goes on after a
  // request that failed.
  const [answers, setAnswers] = useState(0);
  const refresh = useCallback(async () => {
    try {
      const next = await fetchGithubState();
      if (alive.current) setState(next);
    } catch (e) {
      if (alive.current) setError(messageOf(e));
    } finally {
      if (alive.current) setAnswers((n) => n + 1);
    }
  }, []);

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  // While GitHub waits for the code: ask again until it is entered, refused or expired.
  useEffect(() => {
    if (!enabled || state?.kind !== "waiting") return;
    const timer = setTimeout(() => void refresh(), POLL_MS);
    return () => clearTimeout(timer);
  }, [state, answers, refresh]);

  // Signed in without a repository: the accounts to create it in.
  const needsAccounts =
    state?.kind === "connected" &&
    !state.repository &&
    !state.origin &&
    !state.otherOrigin;
  useEffect(() => {
    if (!enabled || !needsAccounts) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const next = await fetchGithubAccounts();
        if (alive.current) setAccounts(next);
      } catch (e) {
        if (alive.current) setError(messageOf(e));
      }
      if (alive.current && Date.now() < installUntil.current)
        timer = setTimeout(() => void load(), POLL_MS);
    };
    void load();
    return () => clearTimeout(timer);
  }, [needsAccounts, installWaits]);

  const run = useCallback((step: () => Promise<GithubLocalState>) => {
    setBusy(true);
    setError(null);
    step()
      .then((next) => alive.current && setState(next))
      .catch((e: unknown) => alive.current && setError(messageOf(e)))
      .finally(() => alive.current && setBusy(false));
  }, []);

  const push = useCallback(() => {
    setBusy(true);
    setError(null);
    pushToGithub()
      .then(async (result) => {
        if (!alive.current) return;
        if (!result.ok) setError(result.error);
        await refresh();
      })
      .catch((e: unknown) => alive.current && setError(messageOf(e)))
      .finally(() => alive.current && setBusy(false));
  }, [refresh]);

  // The state names the install page, so it opens even when the accounts never loaded.
  const installUrl =
    state?.kind === "connected" ? state.installUrl : accounts?.installUrl;
  const openInstall = useCallback(() => {
    if (installUrl) window.open(installUrl, "_blank", "noopener,noreferrer");
    installUntil.current = Date.now() + INSTALL_WAIT_MS;
    setInstallWaits((n) => n + 1);
  }, [installUrl]);

  return {
    state,
    accounts,
    error,
    busy,
    connect: () => run(startGithubConnect),
    cancel: () => run(cancelGithubConnect),
    disconnect: () => run(disconnectGithub),
    create: (owner) => run(() => chooseGithubRepository({ owner })),
    useOrigin: () => run(() => chooseGithubRepository({ useOrigin: true })),
    push,
    openInstall,
  };
}
