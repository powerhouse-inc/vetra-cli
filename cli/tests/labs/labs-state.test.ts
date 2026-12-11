import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentStatus } from "../../src/auth/agent-files.js";
import { setRequireAdminIdentity } from "../../src/auth/owner-rule.js";
import { authorizeLine, currentLabs, labsLine, startLabsLookup } from "../../src/labs/labs-state.js";

const ACME = "https://renown.acme.example";
let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "vetra-labs-state-"));
});
afterEach(() => {
  setRequireAdminIdentity(undefined);
  rmSync(project, { recursive: true, force: true });
});

function tieProject(url?: string) {
  writeFileSync(
    join(project, "powerhouse.config.json"),
    JSON.stringify(url ? { auth: { admins: [], renown: { url } } } : {}),
  );
}

describe("what Studio says about Labs", () => {
  it("names each result as the design words it", () => {
    expect(labsLine({ kind: "found", renownUrl: ACME, labs: "https://acme.example", appDid: "did:key:l" })).toBe(
      "Vetra Labs: https://acme.example (announced through https://renown.acme.example)",
    );
    expect(labsLine({ kind: "none", reason: "no-labs", renownUrl: ACME })).toBe(
      "Vetra Labs: none found through https://renown.acme.example",
    );
    expect(labsLine({ kind: "unreachable", renownUrl: ACME, error: "offline" })).toBe(
      "Vetra Labs: https://renown.acme.example cannot be reached; Studio works locally",
    );
    expect(
      labsLine({
        kind: "several",
        renownUrl: ACME,
        candidates: [
          { labs: "https://a.example", appDid: "did:key:a" },
          { labs: "https://b.example", appDid: "did:key:b" },
        ],
      }),
    ).toBe(
      "Vetra Labs: several announce themselves through https://renown.acme.example: https://a.example, https://b.example. Studio uses none until one is chosen.",
    );
    expect(labsLine({ kind: "none", reason: "no-renown" })).toBeUndefined();
    expect(labsLine({ kind: "none", reason: "public-renown", renownUrl: "https://www.renown.id" })).toBeUndefined();
  });

  it("asks for approval at the project's company Renown until it is given there", () => {
    const status = (o: Partial<AgentStatus>) =>
      ({ kind: "pseudonym", authorized: true, ...o }) as AgentStatus;
    tieProject(ACME);
    expect(authorizeLine(project, status({}))).toBe("Authorize at https://renown.acme.example to use Vetra Labs.");
    expect(authorizeLine(project, status({ kind: "renown", authorized: false }))).toBe(
      "Authorize at https://renown.acme.example to use Vetra Labs.",
    );
    expect(authorizeLine(project, status({ kind: "renown", authorized: true }))).toBeUndefined();
    tieProject();
    expect(authorizeLine(project, status({}))).toBeUndefined();
  });

  it("looks Labs up once per run, and logs one line", async () => {
    tieProject(ACME);
    const discover = vi.fn(() => Promise.resolve({ answered: false }));
    const lines: string[] = [];
    startLabsLookup(project, (line) => lines.push(line), { discover });
    startLabsLookup(project, (line) => lines.push(line), { discover });
    await vi.waitFor(() => expect(lines).toHaveLength(1));
    expect(discover).toHaveBeenCalledTimes(1);
    expect(lines[0]).toBe("Vetra Labs: https://renown.acme.example cannot be reached; Studio works locally");
  });

  it("logs an unreachable Renown when the lookup itself fails", async () => {
    tieProject(ACME);
    const discover = vi.fn(() => Promise.reject(new Error("boom")));
    const lines: string[] = [];
    startLabsLookup(project, (line) => lines.push(line), { discover });
    await vi.waitFor(() => expect(lines).toHaveLength(1));
    expect(lines[0]).toBe("Vetra Labs: https://renown.acme.example cannot be reached; Studio works locally");
  });
});

describe("a Studio hosted on vetra.io", () => {
  it("looks no Labs up and asks for no approval at the project's Renown", async () => {
    setRequireAdminIdentity(true);
    tieProject(ACME);
    const discover = vi.fn(() => Promise.resolve({ answered: false }));
    const lines: string[] = [];
    startLabsLookup(project, (line) => lines.push(line), { discover });
    expect(await currentLabs(project)).toEqual({ kind: "none", reason: "cloud-studio" });
    expect(discover).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
    expect(authorizeLine(project, { kind: "renown", authorized: false } as AgentStatus)).toBeUndefined();
  });
});
