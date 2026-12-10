/**
 * Settings → GitHub of a Studio on the developer's machine: sign in with
 * GitHub (a short code entered at github.com), create the private repository
 * or use the project's own, and Push. The sign-in stays on this computer; a
 * hosted Studio shows `GithubStatusLine` instead.
 */
import { useEffect, useState } from "react";
import { useGithubConnection } from "./GithubConnection.js";

const ACTION =
  "rounded px-1 font-medium text-vetra-primary hover:underline disabled:cursor-not-allowed disabled:opacity-50";
const REVOKE_URL = "https://github.com/settings/apps/authorizations";

const bare = (url: string) =>
  url.replace(/^https?:\/\//, "").replace(/\/$/, "");

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function LocalGithubPanel() {
  const github = useGithubConnection();
  const { state, accounts, error, busy } = github;
  const [owner, setOwner] = useState("");
  const installations = accounts?.installations ?? [];

  // The first account where the app is installed, until the person picks another.
  useEffect(() => {
    if (!installations.some((i) => i.login === owner))
      setOwner(installations[0]?.login ?? "");
  }, [installations, owner]);

  const alert = error ? (
    <span role="alert" className="text-destructive">
      {error}
    </span>
  ) : null;

  if (!state)
    return (
      <p className="text-muted-foreground">{alert ?? "Checking GitHub…"}</p>
    );

  if (state.kind === "unavailable") {
    return (
      <p className="text-muted-foreground">
        {state.reason === "no-client-id"
          ? "GitHub isn't set up for this Studio: no GitHub App client id (VETRA_LOCAL_GITHUB_CLIENT_ID)."
          : "A hosted Studio connects GitHub through Vetra Cloud."}
      </p>
    );
  }

  if (state.kind === "not-connected") {
    return (
      <div className="flex flex-col gap-1 text-muted-foreground">
        <p>
          Not connected.{" "}
          <button
            type="button"
            className={ACTION}
            disabled={busy}
            onClick={github.connect}
          >
            Connect
          </button>
        </p>
        {state.error ? (
          <span role="alert" className="text-destructive">
            {state.error}
          </span>
        ) : (
          alert
        )}
      </div>
    );
  }

  if (state.kind === "waiting") {
    return (
      <div className="flex flex-col gap-1 text-muted-foreground">
        <p>
          Enter{" "}
          <strong className="font-mono text-foreground">
            {state.userCode}
          </strong>{" "}
          at {bare(state.verificationUri)}
        </p>
        <p>
          <a
            className={ACTION}
            href={state.verificationUri}
            target="_blank"
            rel="noreferrer"
          >
            Open GitHub
          </a>{" "}
          waiting…{" "}
          <button
            type="button"
            className={ACTION}
            disabled={busy}
            onClick={github.cancel}
          >
            Cancel
          </button>
        </p>
        {alert}
      </div>
    );
  }

  const disconnect = (
    <>
      <button
        type="button"
        className={ACTION}
        disabled={busy}
        onClick={github.disconnect}
      >
        Disconnect
      </button>
      <span className="text-xs">
        Disconnect signs GitHub out of Studio on this computer.{" "}
        <a
          className={ACTION}
          href={REVOKE_URL}
          target="_blank"
          rel="noreferrer"
        >
          Revoke on GitHub
        </a>
      </span>
    </>
  );

  if (state.repository) {
    return (
      <div className="flex flex-col gap-1 text-muted-foreground">
        <p>
          Saved to {bare(state.repository.url)}
          {state.lastPush
            ? ` · last push ${time(state.lastPush.at)} (${state.lastPush.sha.slice(0, 7)})`
            : ""}{" "}
          <button
            type="button"
            className={ACTION}
            disabled={busy}
            onClick={github.push}
          >
            Push
          </button>
        </p>
        {alert}
        <p className="flex flex-wrap items-baseline gap-x-2">{disconnect}</p>
      </div>
    );
  }

  if (state.otherOrigin) {
    return (
      <div className="flex flex-col gap-1 text-muted-foreground">
        <p>Signed in as {state.login}.</p>
        <p>
          This project&apos;s origin isn&apos;t on github.com; Studio leaves it
          as it is.
        </p>
        {alert}
        <p className="flex flex-wrap items-baseline gap-x-2">{disconnect}</p>
      </div>
    );
  }

  if (state.origin) {
    return (
      <div className="flex flex-col gap-1 text-muted-foreground">
        <p>Signed in as {state.login}.</p>
        <p>
          Use github.com/{state.origin.owner}/{state.origin.name}{" "}
          <button
            type="button"
            className={ACTION}
            disabled={busy}
            onClick={github.useOrigin}
          >
            Use
          </button>
        </p>
        {alert}
        <p className="flex flex-wrap items-baseline gap-x-2">{disconnect}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1 text-muted-foreground">
      <p>Signed in as {state.login}.</p>
      {state.declared ? (
        <p>
          Use github.com/{state.declared.owner}/{state.declared.name}{" "}
          <button
            type="button"
            className={ACTION}
            disabled={busy}
            onClick={github.useOrigin}
          >
            Use
          </button>
        </p>
      ) : null}
      {installations.length > 0 ? (
        <p>
          Create a private repository in{" "}
          <select
            aria-label="Account"
            className="rounded border border-border bg-background px-1"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
          >
            {installations.map((i) => (
              <option key={i.id} value={i.login}>
                {i.login}
              </option>
            ))}
          </select>{" "}
          named {state.suggestedName}{" "}
          <button
            type="button"
            className={ACTION}
            disabled={busy || !owner}
            onClick={() => github.create(owner)}
          >
            Create
          </button>
        </p>
      ) : (
        <p>
          Install the Vetra Studio app on your account or organisation first.
        </p>
      )}
      <p>
        <button type="button" className={ACTION} onClick={github.openInstall}>
          Install on another account…
        </button>
      </p>
      {alert}
      <p className="flex flex-wrap items-baseline gap-x-2">{disconnect}</p>
    </div>
  );
}
