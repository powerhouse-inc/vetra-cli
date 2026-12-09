/**
 * The company's Vetra Labs for this Studio run: looked up once in the
 * background when Studio starts, never blocking it, and held for the run.
 * `whoami`, the preview server's `/labs` and the later steps read it here.
 */
import type { AgentStatus } from "../auth/agent-files.js";
import { requireAdminIdentity } from "../auth/owner-rule.js";
import { findLabs, type FindLabsDeps, type LabsLookup } from "./find-labs.js";
import { companyRenownOf } from "./project-renown.js";
import { projectRenownUrl } from "@powerhousedao/shared/clis/identity";

const runs = new Map<string, Promise<LabsLookup>>();

function lookup(workdir: string, deps?: FindLabsDeps): Promise<LabsLookup> {
  // A Studio hosted on vetra.io keeps vetra.io's Renown, whatever the project names.
  if (requireAdminIdentity()) return Promise.resolve({ kind: "none", reason: "cloud-studio" });
  return findLabs(projectRenownUrl(workdir), deps);
}

/** Starts the run's lookup in the background, once per workdir; logs its line. */
export function startLabsLookup(workdir: string, log?: (line: string) => void, deps?: FindLabsDeps): void {
  if (runs.has(workdir)) return;
  const run = lookup(workdir, deps);
  runs.set(workdir, run);
  // findLabs answers every failure as a result; a log that throws is dropped.
  void run
    .then((result) => {
      const line = labsLine(result);
      if (line) log?.(line);
    })
    .catch(() => undefined);
}

/** The run's result; starts the lookup when none ran yet. */
export function currentLabs(workdir: string): Promise<LabsLookup> {
  const run = runs.get(workdir);
  if (run) return run;
  const started = lookup(workdir);
  runs.set(workdir, started);
  return started;
}

/** Looks Labs up again, e.g. when the last result was unreachable. */
export function refreshLabs(workdir: string): Promise<LabsLookup> {
  const run = lookup(workdir);
  runs.set(workdir, run);
  return run;
}

/** What Studio says about the lookup; nothing for a project without a company Renown. */
export function labsLine(result: LabsLookup): string | undefined {
  switch (result.kind) {
    case "found":
      return `Vetra Labs: ${result.labs} (announced through ${result.renownUrl})`;
    case "several":
      return `Vetra Labs: several announce themselves through ${result.renownUrl}: ${result.candidates
        .map((c) => c.labs)
        .join(", ")}. Studio uses none until one is chosen.`;
    case "unreachable":
      return `Vetra Labs: ${result.renownUrl} cannot be reached; Studio works locally`;
    case "none":
      return result.reason === "no-labs" && result.renownUrl
        ? `Vetra Labs: none found through ${result.renownUrl}`
        : undefined;
  }
}

/** Asks for the agent's approval at the project's company Renown until it is given there. */
export function authorizeLine(workdir: string, status: AgentStatus): string | undefined {
  // A Studio hosted on vetra.io approves its agent at vetra.io's Renown only.
  if (requireAdminIdentity()) return undefined;
  const company = companyRenownOf(workdir);
  if (!company) return undefined;
  if (status.kind === "renown" && status.authorized) return undefined;
  return `Authorize at ${company} to use Vetra Labs.`;
}
