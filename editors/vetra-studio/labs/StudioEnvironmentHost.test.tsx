// @vitest-environment happy-dom
import { useEnvironmentHost } from "@powerhousedao/vetra/editors/environment-editor";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setLabsSecret } from "../hooks/preview-server-client.js";
import { button, click, render, typeInto } from "../test-utils/render.js";
import { NEEDS_LABS, StudioEnvironmentHost } from "./StudioEnvironmentHost.js";

vi.mock("../hooks/preview-server-client.js", () => ({
  setLabsSecret: vi.fn(async () => undefined),
}));

const LABS = "https://labs.acme.example";

function Probe() {
  const { labsDomain, SecretValueField } = useEnvironmentHost();
  return (
    <div>
      <span data-domain>{labsDomain ?? "none"}</span>
      {SecretValueField ? (
        <SecretValueField environment="env-1" secret="API_KEY" />
      ) : null}
    </div>
  );
}

const mount = (labsUrl?: string) =>
  render(
    <StudioEnvironmentHost labsUrl={labsUrl}>
      <Probe />
    </StudioEnvironmentHost>,
  );

describe("StudioEnvironmentHost", () => {
  beforeEach(() => vi.clearAllMocks());

  it("provides the Labs domain", () => {
    const page = mount(`${LABS}/d/d1`);
    expect(page.querySelector("[data-domain]")?.textContent).toBe(
      "labs.acme.example",
    );
  });

  it("the secret field saves through /labs/secret", async () => {
    const page = mount(LABS);
    const input = page.querySelector("input");
    expect(input?.type).toBe("password");
    typeInto(input, "s3cret");
    await act(async () => click(button(page, "Save")));
    expect(setLabsSecret).toHaveBeenCalledWith("env-1", "API_KEY", "s3cret");
    expect(page.querySelector("input")?.value).toBe("");
  });

  it("the secret field is disabled without Labs", () => {
    const page = mount(undefined);
    expect(page.querySelector("[data-domain]")?.textContent).toBe("none");
    expect(page.querySelector("input")?.disabled).toBe(true);
    expect(button(page, "Save")?.disabled).toBe(true);
    expect(page.textContent).toContain(NEEDS_LABS);
    expect(NEEDS_LABS).toBe("Connect Vetra Labs to set secret values.");
  });
});
