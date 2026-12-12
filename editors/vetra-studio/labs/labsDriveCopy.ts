/**
 * What the Studio says of the drive's connection to Vetra Labs: a short word
 * for the top bar, a line for Settings › Vetra Labs.
 */
import type { LabsDriveState } from "../hooks/preview-server-client.js";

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
      return "Approve once at Renown that this app syncs its drive for you, then Studio connects.";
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
