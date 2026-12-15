/**
 * What the environment editor takes from Studio: the Labs domain (an
 * environment's address is `https://<subdomain>.<labsDomain>`) and a field
 * that sets a secret's value at Vetra Labs through Studio's Cli. The value
 * lives only in the field and in the request body; the document never holds it.
 */
import {
  EnvironmentHostProvider,
  type EnvironmentHost,
} from "@powerhousedao/vetra/editors/environment-editor";
import { useMemo, useState, type ComponentType, type ReactNode } from "react";
import { setLabsSecret } from "../hooks/preview-server-client.js";

export const NEEDS_LABS = "Connect Vetra Labs to set secret values.";

type SecretFieldProps = { environment: string; secret: string };

/** The host of a Labs address (`https://labs.acme.example/d/1` gives `labs.acme.example`). */
export function labsDomainOf(labsUrl: string | undefined): string | undefined {
  if (!labsUrl) return undefined;
  try {
    return new URL(labsUrl).host || undefined;
  } catch {
    return undefined;
  }
}

function secretField(enabled: boolean): ComponentType<SecretFieldProps> {
  return function SecretValueField({ environment, secret }) {
    const [value, setValue] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [saved, setSaved] = useState(false);

    const save = () => {
      setBusy(true);
      setError(null);
      setSaved(false);
      setLabsSecret(environment, secret, value)
        .then(() => {
          setValue("");
          setSaved(true);
        })
        .catch((e: unknown) =>
          setError(e instanceof Error ? e.message : String(e)),
        )
        .finally(() => setBusy(false));
    };

    return (
      <div className="flex flex-col gap-1">
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (enabled && value && !busy) save();
          }}
        >
          <input
            type="password"
            autoComplete="off"
            aria-label={`Value of ${secret}`}
            value={value}
            disabled={!enabled || busy}
            onChange={(event) => setValue(event.target.value)}
            className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-sm"
          />
          <button
            type="submit"
            disabled={!enabled || busy || !value}
            className="h-8 rounded-md border border-border px-3 text-xs font-medium disabled:opacity-50"
          >
            Save
          </button>
        </form>
        {!enabled ? (
          <p className="text-xs text-muted-foreground">{NEEDS_LABS}</p>
        ) : null}
        {saved ? <p className="text-xs text-muted-foreground">Saved.</p> : null}
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
      </div>
    );
  };
}

/** Provides the environment editor's host slots; `labsUrl` is the Labs (or the drive at it), absent without Labs. */
export function StudioEnvironmentHost({
  labsUrl,
  children,
}: {
  labsUrl?: string;
  children: ReactNode;
}) {
  const labsDomain = labsDomainOf(labsUrl);
  const host = useMemo<EnvironmentHost>(
    () => ({ labsDomain, SecretValueField: secretField(labsDomain != null) }),
    [labsDomain],
  );
  return (
    <EnvironmentHostProvider host={host}>{children}</EnvironmentHostProvider>
  );
}
