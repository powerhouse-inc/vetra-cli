import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { companyRenownOf, isPublicRenown } from "../../src/labs/project-renown.js";

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "vetra-project-renown-"));
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

/** A project whose powerhouse.config.json names `url` (none when undefined). */
function project_(url?: string) {
  writeFileSync(
    join(project, "powerhouse.config.json"),
    JSON.stringify(url ? { auth: { admins: [], renown: { url } } } : {}),
  );
  return project;
}

describe("the project's company Renown", () => {
  it("is the Renown the project names, spelled one way", () => {
    expect(companyRenownOf(project_("https://Renown.Acme.Example/"))).toBe("https://renown.acme.example");
  });

  it("is none for a public Renown, or a project that names none", () => {
    expect(companyRenownOf(project_("https://www.renown.id/"))).toBeUndefined();
    expect(companyRenownOf(project_("https://renown-staging.vetra.io"))).toBeUndefined();
    expect(companyRenownOf(project_())).toBeUndefined();
    expect(isPublicRenown("https://WWW.renown.id")).toBe(true);
    expect(isPublicRenown("https://renown.acme.example")).toBe(false);
  });
});
