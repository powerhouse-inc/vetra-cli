/**
 * The top bar's word on the Studio drive's connection to Vetra Labs ("Sync
 * live", "Approve sync", …), beside the account menu. Nothing shows while no
 * Labs is announced for the project. A click opens Settings › Vetra Labs.
 * The live region (`role="status"`) holds the word alone; the button that
 * opens Settings sits beside it, named by its `aria-label`.
 */
import type { LabsDriveState } from "../hooks/preview-server-client.js";
import { labsDriveShort } from "../labs/labsDriveCopy.js";

const TONE: Partial<Record<LabsDriveState["state"], string>> = {
  live: "bg-emerald-500",
  "approval-pending": "bg-amber-500",
  "dead-letters": "bg-amber-500",
  "owned-elsewhere": "bg-destructive",
  error: "bg-destructive",
};

const WRAPPER =
  "inline-flex min-w-0 max-w-[14rem] shrink items-center text-xs font-medium text-muted-foreground";

export function LabsDriveIndicator({
  drive,
  onOpen,
}: {
  drive: LabsDriveState | null;
  onOpen?: () => void;
}) {
  const text = drive ? labsDriveShort(drive) : undefined;
  if (!drive || !text) return null;
  const dot = (
    <span
      aria-hidden="true"
      className={`h-1.5 w-1.5 shrink-0 rounded-full ${TONE[drive.state] ?? "bg-muted-foreground"}`}
    />
  );
  if (!onOpen) {
    return (
      <span
        role="status"
        data-labs-drive={drive.state}
        className={`${WRAPPER} gap-1.5 px-1`}
      >
        {dot}
        <span className="truncate">{text}</span>
      </span>
    );
  }
  return (
    <span data-labs-drive={drive.state} className={WRAPPER}>
      <span role="status" className="sr-only">
        {text}
      </span>
      <button
        type="button"
        aria-label={`${text}: open Vetra Labs in Settings`}
        onClick={onOpen}
        className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-border px-2.5 py-1 hover:bg-accent hover:text-foreground"
      >
        {dot}
        <span className="truncate">{text}</span>
      </button>
    </span>
  );
}
