import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAgentStatus } from "../../src/auth/agent-files.js";
import { getCloudAgent, getRegistryToken, setRequireAdminIdentity } from "../../src/auth/renown.js";
import { getPreviewAuthToken } from "../../src/helpers/reactor-project-preview.js";

const ACME = "https://renown.acme.example";
const CLOUD = "https://www.renown.id";

let root: string;
let workdir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vetra-cloud-renown-"));
  workdir = join(root, "project");
  mkdirSync(workdir);
  vi.stubEnv("PH_IDENTITY_HOME", join(root, "identities"));
  vi.stubEnv("PH_USER_DATA_DIR", undefined);
  vi.stubEnv("PH_IDENTITY_KEY", undefined);
  vi.stubEnv("ADMINS", "0x00000000000000000000000000000000000000aa");
});
afterEach(() => {
  setRequireAdminIdentity(undefined);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function tieProject(url?: string) {
  writeFileSync(
    join(workdir, "powerhouse.config.json"),
    JSON.stringify(url ? { auth: { admins: [], renown: { url } } } : {}),
  );
}

describe("Vetra Cloud in a project tied to a Renown", () => {
  it("refuses vetra.io's cloud in a project tied to a company Renown", async () => {
    tieProject(`${ACME}/`);
    await expect(getCloudAgent(workdir, CLOUD)).rejects.toThrow(
      `This project signs at ${ACME}; Vetra Cloud needs an approval at ${CLOUD}.`,
    );
  });

  it("lets the cloud through in a project tied to a public Renown, or none", async () => {
    tieProject("https://www.renown.id/");
    await expect(getCloudAgent(workdir, CLOUD)).resolves.toBeUndefined();
    tieProject();
    await expect(getCloudAgent(workdir, CLOUD)).resolves.toBeUndefined();
  });

  it("mints the preview's and the registry's bearers without the cloud's refusal", async () => {
    tieProject(ACME);
    await expect(
      getPreviewAuthToken(workdir, { cloudRenownUrl: CLOUD }, { url: "http://127.0.0.1:4001/graphql" }),
    ).resolves.toBeUndefined();
    await expect(getRegistryToken(workdir, CLOUD, "https://registry.acme.example")).resolves.toBeNull();
  });

  it("leaves a Studio hosted on vetra.io as it was", async () => {
    setRequireAdminIdentity(true);
    tieProject(ACME);
    await expect(getCloudAgent(workdir, CLOUD)).resolves.toBeUndefined();
    expect(readAgentStatus(workdir)).toMatchObject({ kind: "renown", needsApproval: true });
  });
});
