/**
 * Push a local Studio project to its GitHub repository, when the person clicks
 * Push: commit what is there as the signed-in user, then push `main`. No
 * force push, no merge. The token reaches git for the one push command only,
 * as an HTTP header (`tokenEnv`), with the user's credential helpers cut out;
 * it is never written to the repository's config or a remote URL, and it is
 * redacted from every error.
 */
import { realpathSync } from "node:fs";
import { ensureWorkspaceGitignore } from "../helpers/workspace-git.js";
import {
  assertMergeFinished,
  MAIN_BRANCH,
  stageAll,
  workspaceGit,
  type GitAuthor,
} from "../launch/git-versions.js";
import { tokenEnv } from "../launch/mirror.js";

export const COMMIT_MESSAGE = "Save from Vetra Studio";
export const PUSH_COPY = {
  notFastForward: "GitHub has changes Studio doesn't have yet.",
  notMain: (branch: string) => `Studio pushes main; this project is on ${branch}.`,
  noGit: "Studio needs git to save to GitHub. Install git, then try again.",
  inside: "This project sits inside another git repository; Studio connects a project that is its own repository.",
  mergeUnfinished: "A merge isn't finished in this project. Finish it (or abort it), then Push again.",
  phTracked:
    "This project's git tracks .ph/, where the agent keeps its keys. Studio won't push it: run `git rm -r --cached .ph`, commit, then Push again.",
  workflows: "GitHub refused the workflow files: the Vetra Studio app needs the Workflows permission.",
  refused: (detail: string) => `GitHub refused the push: ${detail}`,
} as const;

const PUSH_TIMEOUT_MS = 120_000;

/** `{ owner, name }` for a GitHub remote: `https://github.com/<owner>/<name>(.git)`,
 * `git@github.com:<owner>/<name>(.git)` or `ssh://git@github.com/<owner>/<name>(.git)`;
 * undefined for anything else (another host, credentials in the URL). */
export function githubOrigin(remoteUrl: string): { owner: string; name: string } | undefined {
  const path = "([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\\/([A-Za-z0-9._-]+?)(?:\\.git)?\\/?$";
  const forms = [
    new RegExp(`^https:\\/\\/github\\.com\\/${path}`),
    new RegExp(`^git@github\\.com:${path}`),
    new RegExp(`^ssh:\\/\\/git@github\\.com\\/${path}`),
  ];
  for (const form of forms) {
    const match = form.exec(remoteUrl.trim());
    if (match) return { owner: match[1], name: match[2] };
  }
  return undefined;
}

/** The HTTPS address Studio pushes to: the token goes over HTTPS only, whatever `origin` is. */
export function githubHttpsUrl(repo: { owner: string; name: string }): string {
  return `https://github.com/${repo.owner}/${repo.name}.git`;
}

async function gitMaybe(workdir: string, args: string[]): Promise<string | undefined> {
  try {
    return await workspaceGit(workdir, args);
  } catch {
    return undefined;
  }
}

/** The project's own `origin` URL, when the project is its own git repository. */
export async function readOrigin(workdir: string): Promise<string | undefined> {
  if (!(await ownRepository(workdir))) return undefined;
  return (await gitMaybe(workdir, ["remote", "get-url", "origin"])) || undefined;
}

/** Whether `workdir` is the top of its own git repository (not a folder of another one). */
async function ownRepository(workdir: string): Promise<boolean> {
  const top = await gitMaybe(workdir, ["rev-parse", "--show-toplevel"]);
  return top !== undefined && sameDirectory(top, workdir);
}

/** Whether git runs here: missing (ENOENT) and a stub that only prints how to install it
 * (macOS without the developer tools) both read as no git. */
export async function gitReady(workdir: string): Promise<boolean> {
  return (await gitMaybe(workdir, ["--version"])) !== undefined;
}

/** Makes `workdir` a git repository on `main` that Studio can push, or says why not (the
 * plain words): a project inside another repository, or one whose commits are on another
 * branch. A new repository starts on `main`; an unborn branch is pointed at `main`. */
export async function prepareLocalRepository(workdir: string): Promise<string | undefined> {
  const top = await gitMaybe(workdir, ["rev-parse", "--show-toplevel"]);
  if (top === undefined) {
    await workspaceGit(workdir, ["init", "-q", "-b", MAIN_BRANCH]);
    return undefined;
  }
  if (!sameDirectory(top, workdir)) return PUSH_COPY.inside;
  const hasCommits = (await gitMaybe(workdir, ["rev-parse", "-q", "--verify", "HEAD^{commit}"])) !== undefined;
  const branch = await gitMaybe(workdir, ["symbolic-ref", "--short", "-q", "HEAD"]);
  if (branch === MAIN_BRANCH) return undefined;
  if (hasCommits && branch === "master" && (await unpushedSoleBranch(workdir))) {
    // `ph init` starts on git's default branch, `master` on many machines: a project that has
    // never been pushed anywhere and has no other branch moves to main.
    await workspaceGit(workdir, ["branch", "-m", "master", MAIN_BRANCH]);
    return undefined;
  }
  if (hasCommits) return PUSH_COPY.notMain(branch ?? "a detached commit");
  // An unborn branch holds nothing: point it at main.
  await workspaceGit(workdir, ["symbolic-ref", "HEAD", `refs/heads/${MAIN_BRANCH}`]);
  return undefined;
}

/** No remote at all, and `master` the only branch. */
async function unpushedSoleBranch(workdir: string): Promise<boolean> {
  const remotes = await gitMaybe(workdir, ["remote"]);
  const branches = await gitMaybe(workdir, ["for-each-ref", "--format=%(refname)", "refs/heads"]);
  return remotes === "" && branches === "refs/heads/master";
}

function sameDirectory(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

export interface PushInput {
  workdir: string;
  token: string;
  author: GitAuthor;
  /** Where to push; the project's `origin` unless a test names another. */
  remote?: string;
}

export type PushResult = { ok: true; sha: string } | { ok: false; error: string };

export async function pushProject(input: PushInput): Promise<PushResult> {
  const { workdir, token, author } = input;
  const redact = redactor(token);
  try {
    if (!(await gitReady(workdir))) return { ok: false, error: PUSH_COPY.noGit };
    const refusal = await prepareLocalRepository(workdir);
    if (refusal) return { ok: false, error: refusal };
    // Conflict markers are never committed: `add -A` would take them as resolved.
    try {
      await assertMergeFinished(workdir);
    } catch {
      return { ok: false, error: PUSH_COPY.mergeUnfinished };
    }
    ensureWorkspaceGitignore(workdir);
    // As the hosted flow does: `.ph` (the agent's keys) is never committed. A project whose
    // history tracks it is refused, with the index put back as it was.
    try {
      await stageAll(workdir);
    } catch (error) {
      await gitMaybe(workdir, ["reset", "-q"]);
      if (/agent runtime directory/.test(String((error as Error).message))) {
        return { ok: false, error: PUSH_COPY.phTracked };
      }
      throw error;
    }
    if (await workspaceGit(workdir, ["diff", "--cached", "--name-only"])) {
      await workspaceGit(workdir, ["commit", "-q", "-m", COMMIT_MESSAGE], { author });
    }
    const sha = await workspaceGit(workdir, ["rev-parse", "HEAD"]);
    try {
      await workspaceGit(workdir, ["push", "-q", input.remote ?? "origin", `${MAIN_BRANCH}:${MAIN_BRANCH}`], {
        env: tokenEnv(token),
        config: ["-c", "credential.helper="],
        timeoutMs: PUSH_TIMEOUT_MS,
      });
    } catch (error) {
      return { ok: false, error: classifyPush(redact(String((error as Error).message))) };
    }
    return { ok: true, sha };
  } catch (error) {
    return { ok: false, error: redact(String((error as Error).message)) };
  }
}

function classifyPush(detail: string): string {
  if (/\[rejected\]|non-fast-forward|fetch first/i.test(detail)) return PUSH_COPY.notFastForward;
  if (/create or update workflow|without `?workflows`? permission/i.test(detail)) return PUSH_COPY.workflows;
  return PUSH_COPY.refused(detail.replace(/^git push failed:\s*/, ""));
}

/** Removes the token, and the header git was given, from a text. */
function redactor(token: string): (text: string) => string {
  const header = Buffer.from(`x-access-token:${token}`).toString("base64");
  return (text) => text.split(token).join("[token]").split(header).join("[token]");
}
