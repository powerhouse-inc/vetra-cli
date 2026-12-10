/**
 * A manual end-to-end check of a local Studio's GitHub connection against
 * real GitHub. Not run by CI: a person types the code at github.com.
 *
 *   VETRA_LOCAL_GITHUB_CLIENT_ID=<the vetra-studio App's client id> \
 *     pnpm exec tsx cli/scripts/github-local-e2e.ts
 *
 * It signs in with the device flow into a throwaway identity folder (your
 * own GitHub sign-in in ~/.ph is not touched), lists where the app is
 * installed, creates a private repository `vetra-e2e-<time>` in the first
 * account, pushes a temp project, and checks:
 * - GitHub's `main` is the commit Studio pushed;
 * - the project's `.git/config` holds no token;
 * - the sign-in file is mode 0600.
 * It ends with the repository's address: delete that repository afterwards.
 *
 * Settings: VETRA_LOCAL_GITHUB_CLIENT_ID (required), VETRA_LOCAL_GITHUB_APP_SLUG
 * (default vetra-studio).
 */
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const clientId = process.env.VETRA_LOCAL_GITHUB_CLIENT_ID?.trim();
if (!clientId) {
  console.error("Set VETRA_LOCAL_GITHUB_CLIENT_ID to the vetra-studio App's client id.");
  process.exit(1);
}
const appSlug = process.env.VETRA_LOCAL_GITHUB_APP_SLUG?.trim() || "vetra-studio";

const { LocalGithub } = await import("../src/github-local/local-github.js");
const { githubAccessToken, githubTokenFile } = await import("../src/github-local/token-store.js");

const root = mkdtempSync(path.join(tmpdir(), "vetra-github-e2e-"));
const env = { ...process.env, PH_IDENTITY_HOME: path.join(root, "ph", "identities") };
const name = `vetra-e2e-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`;
const workdir = path.join(root, name);
await import("node:fs").then((fs) => fs.mkdirSync(workdir));
writeFileSync(path.join(workdir, "package.json"), `${JSON.stringify({ name, version: "0.0.0" }, null, 2)}\n`);
writeFileSync(path.join(workdir, "README.md"), "A Vetra Studio end-to-end check. Delete this repository.\n");

const github = new LocalGithub({ workdir, cloud: false, clientId, appSlug, env });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fail = (message: string): never => {
  console.error(`FAIL: ${message}`);
  process.exit(1);
};

let state = await github.connect();
if (state.kind !== "waiting") fail(`expected the device flow to start, got ${JSON.stringify(state)}`);
if (state.kind === "waiting") console.log(`Enter ${state.userCode} at ${state.verificationUri}`);
const until = Date.now() + 15 * 60_000;
while (state.kind === "waiting" && Date.now() < until) {
  await sleep(2000);
  state = await github.state();
}
if (state.kind !== "connected") fail(`sign-in did not finish: ${JSON.stringify(state)}`);
console.log(`signed in as ${state.kind === "connected" ? state.login : "?"}`);

let accounts = await github.accounts();
if (accounts.installations.length === 0) {
  console.log(`The app is installed nowhere yet: install it at ${accounts.installUrl} (waiting 2 minutes)`);
  const installUntil = Date.now() + 120_000;
  while (accounts.installations.length === 0 && Date.now() < installUntil) {
    await sleep(2000);
    accounts = await github.accounts();
  }
}
const account = accounts.installations[0] ?? fail("the app is installed on no account");
console.log(`creating a private repository in ${account.login}`);
state = await github.createRepository(account.login);
const repository = state.kind === "connected" ? state.repository : undefined;
if (!repository) fail(`no repository recorded: ${JSON.stringify(state)}`);

const pushed = await github.push();
if (!pushed.ok) fail(`push refused: ${pushed.error}`);
const sha = pushed.ok ? pushed.sha : "";

const login = (await githubAccessToken(clientId, { env })) ?? fail("the sign-in is gone");
const res = await fetch(`https://api.github.com/repos/${repository!.owner}/${repository!.name}/commits/main`, {
  headers: { authorization: `Bearer ${login.accessToken}`, accept: "application/vnd.github+json" },
});
const remoteSha = res.ok ? ((await res.json()) as { sha: string }).sha : `HTTP ${res.status}`;
if (remoteSha !== sha) fail(`GitHub's main is ${remoteSha}, Studio pushed ${sha}`);
const config = readFileSync(path.join(workdir, ".git", "config"), "utf8");
if (config.includes(login.accessToken) || config.includes(login.refreshToken)) fail(".git/config holds the token");
const mode = statSync(githubTokenFile(clientId, env)).mode & 0o777;
if (mode !== 0o600) fail(`the sign-in file is mode ${mode.toString(8)}, not 600`);

console.log(`OK: pushed ${sha.slice(0, 7)} to ${repository!.url}; no token in .git/config; sign-in file 0600.`);
console.log(`Delete the test repository: ${repository!.url}/settings`);
