// @vitest-environment happy-dom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readProduct } from "../shell/useStudioState.js";
import { render } from "../test-utils/render.js";
import {
  PRODUCT_ID,
  buildingOps,
  productDoc,
} from "../test-utils/studioFixtures.js";
import { SettingsDialog } from "./SettingsDialog.js";

const hoisted = vi.hoisted(() => ({
  environmentId: vi.fn<() => Promise<string | null>>(),
}));

vi.mock("../hooks/preview-server-client.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveStudioEnvironmentId: () => hoisted.environmentId(),
}));
vi.mock("../github/LocalGithubPanel.js", () => ({
  LocalGithubPanel: () => <div>Local GitHub panel</div>,
}));
vi.mock("../DeploySection.js", () => ({ DeploySection: () => null }));
vi.mock("../AgentAuthButton.js", () => ({ AgentAuthButton: () => null }));
vi.mock("../WorkspaceExportButton.js", () => ({
  WorkspaceExportButton: () => null,
}));
vi.mock("../VersionBadge.js", () => ({ VersionBadge: () => null }));
vi.mock("../budget/BudgetMeter.js", () => ({ StudioBudgetMeter: () => null }));

const product = () => readProduct(productDoc(...buildingOps()).state.global);

async function settings(): Promise<HTMLElement> {
  const view = render(
    <SettingsDialog
      product={product()}
      productId={PRODUCT_ID}
      onClose={() => {}}
    />,
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return view;
}

beforeEach(() => {
  hoisted.environmentId.mockReset();
});

describe("Settings → GitHub, local or hosted", () => {
  it("shows the local GitHub panel in a Studio with no vetra.io environment", async () => {
    hoisted.environmentId.mockResolvedValue(null);
    expect((await settings()).textContent).toContain("Local GitHub panel");
  });

  it("keeps the first-launch line in a hosted Studio before its first launch", async () => {
    hoisted.environmentId.mockResolvedValue("env-1");
    const text = (await settings()).textContent;
    expect(text).toContain("GitHub becomes available after your first launch.");
    expect(text).not.toContain("Local GitHub panel");
  });

  it("says it is checking while the Studio's settings are read", async () => {
    hoisted.environmentId.mockReturnValue(new Promise<string | null>(() => {}));
    expect((await settings()).textContent).toContain("Checking GitHub…");
  });

  it("hides the product-only sections in a local Studio", async () => {
    hoisted.environmentId.mockResolvedValue(null);
    const view = await settings();
    expect(view.textContent).not.toContain("Live address");
    expect(view.textContent).not.toContain("Who can use it");
    expect(view.querySelector("#studio-product-name")).toBeNull();
    expect(view.textContent).toContain("GitHub");
  });

  it("keeps them in a hosted Studio", async () => {
    hoisted.environmentId.mockResolvedValue("env-1");
    const view = await settings();
    expect(view.textContent).toContain("Live address");
    expect(view.textContent).toContain("Who can use it");
    expect(view.querySelector("#studio-product-name")).not.toBeNull();
  });
});
