/**
 * Settings › Vetra Labs: where the Studio drive's connection to the
 * company's Vetra Labs stands, the Renown link (and its code) to approve the
 * sync while one waits, Connect, and the drive in Vetra Labs. What a service
 * said, and the changes that did not arrive, sit folded under "Details".
 */
import type { LabsDriveView } from "./useLabsDrive.js";
import {
  DETAILS,
  LINK_OPEN_FOR,
  UNUSABLE_APPROVAL,
  WAITING_FOR_STUDIO,
  labsDriveLine,
  renewalLine,
} from "./labsDriveCopy.js";

const ACTION =
  "rounded px-1 font-medium text-vetra-primary hover:underline disabled:cursor-not-allowed disabled:opacity-50";

export const OPEN_IN_LABS = "Open in Vetra Labs ↗";
export const APPROVE_AT_RENOWN = "Approve at Renown ↗";

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function LabsDrivePanel({ view }: { view: LabsDriveView }) {
  const { drive, error, busy, labsUrl, waiting } = view;
  if (!drive) {
    return (
      <p className="text-muted-foreground">
        {error ? (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        ) : waiting ? (
          WAITING_FOR_STUDIO
        ) : (
          "Checking Vetra Labs…"
        )}
      </p>
    );
  }
  const canConnect = !["no-labs", "not-signed-in", "registering"].includes(
    drive.state,
  );
  const detail = "detail" in drive ? drive.detail : undefined;
  const letters = drive.state === "dead-letters" ? (drive.letters ?? []) : [];
  const renewal = "renewal" in drive ? drive.renewal : undefined;
  return (
    <div
      data-labs-drive-panel={drive.state}
      className="flex flex-col gap-1.5 text-muted-foreground"
    >
      <p
        className={
          drive.state === "error" || drive.state === "owned-elsewhere"
            ? "text-destructive"
            : undefined
        }
      >
        {labsDriveLine(drive)}
      </p>
      {drive.state === "approval-pending" ? (
        <>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <a
              href={drive.link}
              target="_blank"
              rel="noreferrer"
              className={ACTION}
            >
              {APPROVE_AT_RENOWN}
            </a>
            {drive.code ? (
              <span>
                Code{" "}
                <span className="font-mono text-foreground">{drive.code}</span>
              </span>
            ) : null}
          </p>
          <p className="text-xs">{LINK_OPEN_FOR}</p>
          {drive.detail ? <p className="text-xs">{UNUSABLE_APPROVAL}</p> : null}
        </>
      ) : null}
      {drive.state === "live" && drive.lastSyncedAt ? (
        <p className="text-xs">Last synced {time(drive.lastSyncedAt)}</p>
      ) : null}
      {renewal ? <p className="text-xs">{renewalLine(renewal)}</p> : null}
      <p className="flex flex-wrap items-center gap-x-3">
        {canConnect ? (
          <button
            type="button"
            className={ACTION}
            disabled={busy || drive.state === "connecting"}
            onClick={view.connect}
          >
            {busy ? "Connecting…" : "Connect"}
          </button>
        ) : null}
        {labsUrl && drive.state !== "no-labs" ? (
          <a href={labsUrl} target="_blank" rel="noreferrer" className={ACTION}>
            {OPEN_IN_LABS}
          </a>
        ) : null}
      </p>
      {detail || letters.length ? (
        <details className="text-xs">
          <summary className="cursor-pointer">{DETAILS}</summary>
          {detail ? <p className="mt-1 break-words">{detail}</p> : null}
          {letters.length ? (
            <ul className="mt-1 list-disc pl-5">
              {letters.map((letter, i) => (
                <li key={`${letter.documentId}-${i}`}>
                  <span className="font-mono">{letter.documentId}</span>:{" "}
                  {letter.errorMessage}
                </li>
              ))}
            </ul>
          ) : null}
        </details>
      ) : null}
      {error ? (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      ) : null}
    </div>
  );
}
