import { describe, expect, it, vi } from "vitest";
import { recordPackageAppDid, recordPackageGithubUrl } from "../../src/github-local/package-doc.js";

const URL_ = "https://github.com/acme/pizza-plaza";

function driveWith(docs: { id: string; name?: string }[]) {
  const execute = vi.fn(async () => ({}));
  const find = vi.fn(async ({ type }: { type: string; parentId: string }) => ({
    results: type === "powerhouse/package" ? docs.map((d) => ({ header: d })) : [],
  }));
  const drive = { driveId: "drive-1", reactor: { client: { find, execute } } };
  return { getDrive: async () => drive as never, execute, find };
}

describe("the package document's GitHub address", () => {
  it("writes githubUrl into the package document", async () => {
    const { getDrive, execute } = driveWith([
      { id: "b", name: "zeta" },
      { id: "a", name: "alpha" },
    ]);
    expect(await recordPackageGithubUrl(getDrive, URL_)).toBe("recorded");
    expect(execute).toHaveBeenCalledTimes(1);
    const [id, branch, actions] = execute.mock.calls[0] as unknown as [string, string, { type: string; input: unknown }[]];
    expect(id).toBe("a");
    expect(branch).toBe("main");
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ type: "SET_PACKAGE_GITHUB_URL", input: { url: URL_ } });
  });

  it("writes the app's DID once, with the model's SET_APP_DID", async () => {
    const setAppDid = vi.fn((input: { appDid: string }) => ({ type: "SET_APP_DID", input }));
    const { getDrive, execute } = driveWith([{ id: "a", name: "alpha" }]);
    expect(await recordPackageAppDid(getDrive, "did:key:zApp", async () => setAppDid)).toBe("recorded");
    expect(execute).toHaveBeenCalledWith("a", "main", [{ type: "SET_APP_DID", input: { appDid: "did:key:zApp" } }]);

    const held = driveWith([]);
    held.find.mockImplementation(async () => ({
      results: [{ header: { id: "a" }, state: { global: { appDid: "did:key:zApp" } } }] as never,
    }));
    expect(await recordPackageAppDid(held.getDrive, "did:key:zOther", async () => setAppDid)).toBe("already");
    expect(held.execute).not.toHaveBeenCalled();
  });

  it("records no DID with a model that has no SET_APP_DID", async () => {
    const { getDrive, execute } = driveWith([{ id: "a" }]);
    expect(await recordPackageAppDid(getDrive, "did:key:zApp", async () => undefined)).toBe("model-without-app-did");
    expect(await recordPackageAppDid(async () => undefined, "did:key:zApp")).toBe("no-package-document");
    expect(execute).not.toHaveBeenCalled();
  });

  it("says when the drive holds no package document", async () => {
    const { getDrive, execute } = driveWith([]);
    expect(await recordPackageGithubUrl(getDrive, URL_)).toBe("no-package-document");
    expect(await recordPackageGithubUrl(async () => undefined, URL_)).toBe("no-package-document");
    expect(execute).not.toHaveBeenCalled();
  });
});
