/**
 * The project's GitHub repository in `package.json` (`repository`, the npm
 * field), committed with the project: a clone knows its repository from it.
 * Studio writes `{ "type": "git", "url": "git+https://github.com/<owner>/<name>.git" }`
 * and reads the field's usual forms.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { githubOrigin } from "./push.js";

type Repo = { owner: string; name: string };

const packageFile = (workdir: string) => path.join(workdir, "package.json");

function readPackage(workdir: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(readFileSync(packageFile(workdir), "utf8")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** `github:owner/name`, `owner/name`, a GitHub URL (also `git+https`, `git+ssh`), or `{ url }`. */
function repoOf(field: unknown): Repo | undefined {
  const text =
    typeof field === "string"
      ? field
      : field && typeof field === "object" && typeof (field as { url?: unknown }).url === "string"
        ? (field as { url: string }).url
        : undefined;
  if (!text) return undefined;
  const shorthand = /^(?:github:)?([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)$/.exec(text.trim());
  if (shorthand) return { owner: shorthand[1], name: shorthand[2] };
  return githubOrigin(text.trim().replace(/^git\+/, ""));
}

export function readPackageRepository(workdir: string): Repo | undefined {
  return repoOf(readPackage(workdir)?.repository);
}

/** Sets `repository`, keeping every other field; two-space JSON and a final newline. */
export function writePackageRepository(workdir: string, repo: Repo): void {
  const pkg = readPackage(workdir);
  if (!pkg) return;
  pkg.repository = { type: "git", url: `git+https://github.com/${repo.owner}/${repo.name}.git` };
  writeFileSync(packageFile(workdir), `${JSON.stringify(pkg, null, 2)}\n`);
}
