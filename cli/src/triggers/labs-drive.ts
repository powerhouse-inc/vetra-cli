/**
 * Labs-drive trigger: connects the Studio drive to the company's Vetra Labs
 * (`labs/connect-drive.ts`) once the gate opens (a `ph login` at the company
 * Renown, the Labs it announces, an app DID), again when that login changes,
 * and moves the sync along while an approval waits or the tab watches
 * (`labs/labs-drive.ts`). A poll never waits on the network. A hosted Studio
 * never connects.
 */
import { defineTrigger } from "../framework.js";
import { isCloudStudio } from "../auth/studio-mode.js";
import { getEmbeddedDrive } from "../helpers/embedded-drive.js";
import { studioLocalGithub } from "../github-local/local-github.js";
import { recordPackageAppDid } from "../github-local/package-doc.js";
import type { LabsDriveState } from "../labs/connect-drive.js";
import { LabsDriveConnection, setLabsDriveConnection } from "../labs/labs-drive.js";

interface TriggerState {
  connection: LabsDriveConnection | undefined;
  /** The tick under way: the next poll does not start another. */
  ticking: boolean;
  /** The last line logged, so a state is said once. */
  said: string | undefined;
}

/** A service's own words after the line, for the terminal. */
const withDetail = (line: string, detail: string | undefined) => (detail ? `${line} (${detail})` : line);

/** What the terminal says of a state; nothing for the quiet ones. */
export function labsDriveLine(state: LabsDriveState): string | undefined {
  switch (state.state) {
    case "approval-pending":
      return withDetail(
        `Vetra Labs: approve the sync at ${state.link}${state.code ? ` (code ${state.code})` : ""}`,
        state.detail,
      );
    case "live":
      return `Vetra Labs: sync live (${state.url})`;
    case "dead-letters":
      return `Vetra Labs: ${state.count} change(s) of the drive did not reach Vetra Labs`;
    case "owned-elsewhere":
      return withDetail(`Vetra Labs: ${state.message}`, state.detail);
    case "error":
      return withDetail(`Vetra Labs: ${state.message}`, state.detail);
    case "not-signed-in":
      return `Vetra Labs: ${state.message}`;
    default:
      return undefined;
  }
}

export const labsDriveTrigger = defineTrigger<TriggerState>({
  id: "labs-drive",
  type: "condition",
  state: () => ({ connection: undefined, ticking: false, said: undefined }),

  async setup(ctx) {
    const workdir = ctx.context.workdir;
    const cloud = isCloudStudio(ctx.context.config);
    const connection = new LabsDriveConnection(workdir, {
      cloud,
      studio: async () => {
        const reactor = await ctx.reactor();
        const driveId =
          (reactor as { personalDriveId?: string } | undefined)?.personalDriveId ??
          (reactor as { driveId?: string } | undefined)?.driveId;
        const switchboardUrl = (reactor as { switchboardUrl?: string } | undefined)?.switchboardUrl;
        return driveId && switchboardUrl ? { driveId, switchboardUrl } : undefined;
      },
      recordAppDid: (appDid) => recordPackageAppDid(() => getEmbeddedDrive(ctx.commandContext), appDid),
      // The preview server's GitHub connection, the one Settings signs in.
      registration: cloud ? {} : { github: async () => studioLocalGithub(workdir)?.repositoryProof() },
    });
    ctx.state.connection = connection;
    setLabsDriveConnection(workdir, connection);
  },

  async teardown(ctx) {
    setLabsDriveConnection(ctx.context.workdir, undefined);
    ctx.state.connection = undefined;
  },

  async poll(ctx) {
    const connection = ctx.state.connection;
    if (!connection || ctx.state.ticking) return null;
    ctx.state.ticking = true;
    const log = ctx.context.log;
    void connection
      .tick()
      .then(() => {
        const line = labsDriveLine(connection.latest);
        if (line && line !== ctx.state.said) log?.info?.(line);
        ctx.state.said = line;
      })
      .catch((err: unknown) =>
        log?.warn?.(`[labs-drive] ${err instanceof Error ? err.message : String(err)}`),
      )
      .finally(() => {
        ctx.state.ticking = false;
      });
    return null;
  },
});
