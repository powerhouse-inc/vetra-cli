/**
 * What the Studio says of the drive's connection to Vetra Labs: a short word
 * for the top bar, a line for Settings › Vetra Labs. The Cli's messages are
 * plain lines; what a service said comes as `detail`, shown folded away.
 */
import type {
  LabsDriveRenewal,
  LabsDriveState,
} from "../hooks/preview-server-client.js";

export const LINK_OPEN_FOR =
  "The link stays open for about 30 minutes after it was made.";
export const UNUSABLE_APPROVAL =
  "Renown answered with an approval the sync cannot use; approve again with this link.";
export const WAITING_FOR_STUDIO = "Waiting for Studio…";
export const DETAILS = "Details";

/** The top bar's word for each state; `no-labs` shows nothing. */
export function labsDriveShort(drive: LabsDriveState): string | undefined {
  switch (drive.state) {
    case "no-labs":
      return undefined;
    case "not-signed-in":
      return "Vetra Labs: sign in";
    case "registering":
      return "Registering the app…";
    case "owned-elsewhere":
      return "Vetra Labs: app owned elsewhere";
    case "approval-pending":
      return "Approve sync";
    case "connecting":
      return "Connecting to Vetra Labs…";
    case "live":
      return "Sync live";
    case "dead-letters":
      return `Sync: ${drive.count} not delivered`;
    case "error":
      return "Vetra Labs: not connected";
  }
}

/** Settings' line for each state. */
export function labsDriveLine(drive: LabsDriveState): string {
  switch (drive.state) {
    case "no-labs":
      return "No Vetra Labs is announced for this project.";
    case "not-signed-in":
      return drive.message;
    case "registering":
      return "Registering this app as yours at your company's Renown…";
    case "owned-elsewhere":
      return drive.message;
    case "approval-pending":
      return drive.again
        ? "The sync's approval at Renown ended: approve it again, then Studio syncs this drive again."
        : "Approve once at Renown that this app syncs its drive for you, then Studio connects.";
    case "connecting":
      return "Connecting this drive to Vetra Labs…";
    case "live":
      return "Sync live: this drive and Vetra Labs hold the same documents.";
    case "dead-letters":
      return `${drive.count} change(s) of this drive did not reach Vetra Labs.`;
    case "error":
      return drive.message;
  }
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString([], {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/** An approval the console cannot renew yet: when it ends, and what then. */
export function renewalLine(renewal: LabsDriveRenewal): string {
  return renewal.endsAt
    ? `Approval ends ${day(renewal.endsAt)}; renewal is not possible yet, approve again after it ends.`
    : "Renewal is not possible yet; approve again after the approval ends.";
}
