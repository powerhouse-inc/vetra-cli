/**
 * The repository a local Studio connected this project to, created or
 * adopted through Settings → GitHub: `<workdir>/.ph/vetra-github.json`.
 * `.ph/` is never committed (Push refuses a project whose git tracks it).
 * The package document's `githubUrl` is written too, best effort; this file
 * is what Studio reads back.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export type ProjectRepository = { owner: string; name: string; url: string };

const recordFile = (workdir: string) => path.join(workdir, ".ph", "vetra-github.json");

export function readProjectRepository(workdir: string): ProjectRepository | undefined {
  try {
    const record = JSON.parse(readFileSync(recordFile(workdir), "utf8")) as Partial<ProjectRepository>;
    return typeof record.owner === "string" && typeof record.name === "string" && typeof record.url === "string"
      ? { owner: record.owner, name: record.name, url: record.url }
      : undefined;
  } catch {
    return undefined;
  }
}

export function writeProjectRepository(workdir: string, repo: ProjectRepository): void {
  mkdirSync(path.dirname(recordFile(workdir)), { recursive: true });
  writeFileSync(recordFile(workdir), `${JSON.stringify(repo, null, 2)}\n`);
}
