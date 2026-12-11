// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "../test-utils/render.js";
import { StudioGithubContext, StudioGithubSlot } from "./StudioGithubSlot.js";

const hoisted = vi.hoisted(() => ({ local: vi.fn<() => boolean | null>() }));

vi.mock("../hooks/useLocalStudio.js", () => ({
  useLocalStudio: () => hoisted.local(),
}));
vi.mock("./LocalGithubPanel.js", () => ({
  LocalGithubPanel: () => <p>Local GitHub panel</p>,
}));
vi.mock("./GithubStatusLine.js", () => ({
  GithubStatusLine: ({ productId }: { productId: string | null }) => (
    <p>Hosted GitHub line for {productId}</p>
  ),
}));

function slotIn(
  context: Parameters<typeof StudioGithubContext.Provider>[0]["value"],
) {
  return render(
    <StudioGithubContext.Provider value={context}>
      <StudioGithubSlot githubUrl={null} />
    </StudioGithubContext.Provider>,
  );
}

beforeEach(() => hoisted.local.mockReset());

describe("the package editor's GitHub section in Studio", () => {
  it("renders the local panel in a local Studio", () => {
    hoisted.local.mockReturnValue(true);
    expect(slotIn({ product: null, productId: null }).textContent).toContain(
      "Local GitHub panel",
    );
  });

  it("renders the hosted status line once launched", () => {
    hoisted.local.mockReturnValue(false);
    const product = { liveVersion: 1 } as never;
    expect(slotIn({ product, productId: "product-1" }).textContent).toContain(
      "Hosted GitHub line for product-1",
    );
  });

  it("says GitHub comes after the first launch", () => {
    hoisted.local.mockReturnValue(false);
    const product = { liveVersion: null } as never;
    expect(slotIn({ product, productId: "product-1" }).textContent).toContain(
      "GitHub becomes available after your first launch.",
    );
  });
});
