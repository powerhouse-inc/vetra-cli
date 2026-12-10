import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { githubOrigin, pushProject } from "../../src/github-local/push.js";

const AUTHOR = { name: "Octo Cat", email: "42+octocat@users.noreply.github.com" };
const TOKEN = "ghu_secret123";

let root: string;
let project: string;
let bare: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" }).trim();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vetra-gh-push-"));
  project = join(root, "project");
  bare = join(root, "remote.git");
  mkdirSync(project);
  writeFileSync(join(project, "package.json"), '{ "name": "@acme/pizza-plaza" }\n');
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("pushing a local Studio project", () => {
  it("commits what is there and pushes main", async () => {
    const result = await pushProject({ workdir: project, token: TOKEN, author: AUTHOR, remote: bare });
    expect(result.ok).toBe(true);
    const sha = result.ok ? result.sha : "";
    expect(git(bare, "rev-parse", "main")).toBe(sha);
    expect(git(project, "log", "-1", "--format=%an <%ae>|%s")).toBe(
      "Octo Cat <42+octocat@users.noreply.github.com>|Save from Vetra Studio",
    );
    expect(readFileSync(join(project, ".gitignore"), "utf8")).toContain(".ph/");
    expect(git(project, "symbolic-ref", "--short", "HEAD")).toBe("main");

    const again = await pushProject({ workdir: project, token: TOKEN, author: AUTHOR, remote: bare });
    expect(again).toEqual({ ok: true, sha });
    expect(git(project, "rev-list", "--count", "HEAD")).toBe("1");
  });

  it("never writes the token into the repository's config", async () => {
    await pushProject({ workdir: project, token: TOKEN, author: AUTHOR, remote: bare });
    expect(readFileSync(join(project, ".git", "config"), "utf8")).not.toContain(TOKEN);
    expect(git(project, "config", "--list")).not.toContain(TOKEN);
    const header = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
    expect(readFileSync(join(project, ".git", "config"), "utf8")).not.toContain(header);
  });

  it("keeps the token out of a failed push's error", async () => {
    // git names the remote in its error; this one carries the token.
    const missing = join(root, TOKEN, "missing.git");
    const result = await pushProject({ workdir: project, token: TOKEN, author: AUTHOR, remote: missing });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("stops when GitHub has changes Studio doesn't have", async () => {
    await pushProject({ workdir: project, token: TOKEN, author: AUTHOR, remote: bare });
    const other = join(root, "other");
    execFileSync("git", ["clone", "-q", bare, other]);
    writeFileSync(join(other, "README.md"), "from elsewhere\n");
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", "elsewhere");
    git(other, "push", "-q", "origin", "main");
    const remoteSha = git(bare, "rev-parse", "main");

    writeFileSync(join(project, "notes.md"), "local\n");
    const result = await pushProject({ workdir: project, token: TOKEN, author: AUTHOR, remote: bare });
    expect(result).toEqual({ ok: false, error: "GitHub has changes Studio doesn't have yet." });
    expect(git(bare, "rev-parse", "main")).toBe(remoteSha);
  });

  it("refuses a non-GitHub origin and another branch, changing nothing", async () => {
    expect(githubOrigin("git@github.com:a/b.git")).toEqual({ owner: "a", name: "b" });
    expect(githubOrigin("ssh://git@github.com/a/b.git")).toEqual({ owner: "a", name: "b" });
    expect(githubOrigin("git@gitlab.com:a/b.git")).toBeUndefined();
    expect(githubOrigin("https://gitlab.com/a/b")).toBeUndefined();
    expect(githubOrigin("https://user:pw@github.com/a/b.git")).toBeUndefined();
    expect(githubOrigin("https://github.com/a/b.git")).toEqual({ owner: "a", name: "b" });
    expect(githubOrigin("https://github.com/acme/pizza.plaza")).toEqual({ owner: "acme", name: "pizza.plaza" });

    git(project, "init", "-q", "-b", "dev");
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "first");
    const result = await pushProject({ workdir: project, token: TOKEN, author: AUTHOR, remote: bare });
    expect(result).toEqual({ ok: false, error: "Studio pushes main; this project is on dev." });
    expect(git(project, "symbolic-ref", "--short", "HEAD")).toBe("dev");
    expect(git(project, "rev-list", "--count", "HEAD")).toBe("1");
  });

  it("never pushes the agent's .ph folder, even one tracked before", async () => {
    git(project, "init", "-q", "-b", "main");
    mkdirSync(join(project, ".ph"));
    writeFileSync(join(project, ".ph", "keypair.json"), '{ "old": true }\n');
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "tracked before Studio");
    writeFileSync(join(project, ".ph", "keypair.json"), '{ "secret": "new" }\n');
    const result = await pushProject({ workdir: project, token: TOKEN, author: AUTHOR, remote: bare });
    expect(result).toEqual({
      ok: false,
      error:
        "This project's git tracks .ph/, where the agent keeps its keys. Studio won't push it: run `git rm -r --cached .ph`, commit, then Push again.",
    });
    expect(git(bare, "for-each-ref")).toBe("");
    expect(git(project, "diff", "--cached", "--name-only")).toBe("");
    expect(git(project, "rev-list", "--count", "HEAD")).toBe("1");
  });

  it("says when git is missing or only a stub", async () => {
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), "#!/bin/sh\necho 'xcode-select: note: no developer tools were found' >&2\nexit 1\n");
    chmodSync(join(bin, "git"), 0o755);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
    try {
      const result = await pushProject({ workdir: project, token: TOKEN, author: AUTHOR, remote: bare });
      expect(result).toEqual({ ok: false, error: "Studio needs git to save to GitHub. Install git, then try again." });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses to push a merge that isn't finished", async () => {
    git(project, "init", "-q", "-b", "main");
    writeFileSync(join(project, "a.txt"), "one\n");
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "one");
    git(project, "checkout", "-q", "-b", "other");
    writeFileSync(join(project, "a.txt"), "two\n");
    git(project, "commit", "-q", "-am", "two");
    git(project, "checkout", "-q", "main");
    writeFileSync(join(project, "a.txt"), "three\n");
    git(project, "commit", "-q", "-am", "three");
    expect(() => git(project, "merge", "-q", "other")).toThrow();
    const result = await pushProject({ workdir: project, token: TOKEN, author: AUTHOR, remote: bare });
    expect(result).toEqual({
      ok: false,
      error: "A merge isn't finished in this project. Finish it (or abort it), then Push again.",
    });
    expect(git(bare, "for-each-ref")).toBe("");
  });

  it("leaves a project inside another git repository alone", async () => {
    execFileSync("git", ["init", "-q", "-b", "main", root]);
    const result = await pushProject({ workdir: project, token: TOKEN, author: AUTHOR, remote: bare });
    expect(result).toEqual({
      ok: false,
      error: "This project sits inside another git repository; Studio connects a project that is its own repository.",
    });
    expect(existsSync(join(project, ".git"))).toBe(false);
  });

  it("renames an unpushed master to main before pushing", async () => {
    git(project, "init", "-q", "-b", "master");
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "ph init");
    const result = await pushProject({ workdir: project, token: TOKEN, author: AUTHOR, remote: bare });
    expect(result.ok).toBe(true);
    expect(git(project, "symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(git(bare, "rev-parse", "main")).toBe(result.ok ? result.sha : "");
  });

  it("leaves master alone when it was pushed somewhere or has company", async () => {
    git(project, "init", "-q", "-b", "master");
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "ph init");
    git(project, "remote", "add", "upstream", bare);
    const withRemote = await pushProject({ workdir: project, token: TOKEN, author: AUTHOR, remote: bare });
    expect(withRemote).toEqual({ ok: false, error: "Studio pushes main; this project is on master." });
    git(project, "remote", "remove", "upstream");
    git(project, "branch", "dev");
    const withBranch = await pushProject({ workdir: project, token: TOKEN, author: AUTHOR, remote: bare });
    expect(withBranch).toEqual({ ok: false, error: "Studio pushes main; this project is on master." });
    expect(git(project, "symbolic-ref", "--short", "HEAD")).toBe("master");
  });
});
