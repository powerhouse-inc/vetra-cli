// @vitest-environment happy-dom
/**
 * The real package editor of @powerhousedao/vetra under Studio's providers:
 * a wrong import path or a second copy of the slot's context fails here.
 */
import { VetraPackageEditor } from "@powerhousedao/vetra/editors";
import { Suspense, type ComponentType } from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "../test-utils/render.js";
import { StudioGithubProviders } from "./StudioGithubSlot.js";

vi.mock("../hooks/useLocalStudio.js", () => ({ useLocalStudio: () => true }));
vi.mock("../hooks/preview-server-client.js", () => ({
  fetchGithubState: () => Promise.resolve({ kind: "not-connected" }),
  fetchGithubAccounts: () =>
    Promise.resolve({ installations: [], installUrl: "" }),
  startGithubConnect: vi.fn(),
  cancelGithubConnect: vi.fn(),
  disconnectGithub: vi.fn(),
  chooseGithubRepository: vi.fn(),
  pushToGithub: vi.fn(),
}));

const pkg = {
  header: { id: "pkg-1", documentType: "powerhouse/package" },
  state: {
    global: {
      name: "pizza",
      description: null,
      category: null,
      author: { name: null, website: null },
      keywords: [],
      githubUrl: null,
      npmUrl: null,
    },
  },
};

describe("the package editor in Studio", () => {
  it("shows Studio's GitHub connection", async () => {
    const Editor = VetraPackageEditor.Component as unknown as ComponentType<{
      document: typeof pkg;
      dispatch: () => void;
      displayToolbar: boolean;
    }>;
    const view = render(
      <StudioGithubProviders product={null} productId={null}>
        <Suspense fallback={<p>loading</p>}>
          <Editor document={pkg} dispatch={vi.fn()} displayToolbar={false} />
        </Suspense>
      </StudioGithubProviders>,
    );
    await vi.waitFor(
      () => expect(view.textContent).toContain("Not connected."),
      { timeout: 5000 },
    );
    expect(view.textContent).toContain("Github Repository");
    expect(view.querySelector("#package-github")).toBeNull();
  });
});
