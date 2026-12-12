/**
 * The top bar's word on the Studio drive's connection to Vetra Labs ("Sync
 * live", "Approve sync", …), beside the account menu. Nothing shows while no
 * Labs is announced for the project. A click opens Settings › Vetra Labs.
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

export function LabsDriveIndicator({
  drive,
  onOpen,
}: {
  drive: LabsDriveState | null;
  onOpen?: () => void;
}) {
  const text = drive ? labsDriveShort(drive) : undefined;
  if (!drive || !text) return null;
  const content = (
    <>
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${TONE[drive.state] ?? "bg-muted-foreground"}`}
      />
      <span className="truncate">{text}</span>
    </>
  );
  return (
    <span
      role="status"
      aria-label={text}
      data-labs-drive={drive.state}
      className="inline-flex min-w-0 max-w-[14rem] shrink items-center text-xs font-medium text-muted-foreground"
    >
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-border px-2.5 py-1 hover:bg-accent hover:text-foreground"
        >
          {content}
        </button>
      ) : (
        <span className="inline-flex min-w-0 items-center gap-1.5 px-1">
          {content}
        </span>
      )}
    </span>
  );
}
