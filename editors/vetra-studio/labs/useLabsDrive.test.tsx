// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "../test-utils/render.js";
import type {
  LabsDriveState,
  LabsInfo,
} from "../hooks/preview-server-client.js";
import { POLL_MS, useLabsDrive, type LabsDriveView } from "./useLabsDrive.js";

const hoisted = vi.hoisted(() => ({
  fetchLabs: vi.fn(),
  connectLabsDrive: vi.fn(),
}));

vi.mock("../hooks/preview-server-client.js", () => ({
  fetchLabs: hoisted.fetchLabs,
  connectLabsDrive: hoisted.connectLabsDrive,
}));

const LABS = "https://labs.acme.example";
const info = (drive: LabsDriveState): LabsInfo => ({
  kind: "found",
  labs: LABS,
  renownUrl: "https://renown.acme.example",
  drive,
});

let view: LabsDriveView | undefined;
function Probe() {
  view = useLabsDrive();
  return null;
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  view = undefined;
  vi.useFakeTimers();
  hoisted.fetchLabs.mockReset();
  hoisted.connectLabsDrive.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("useLabsDrive", () => {
  it("reads the drive's connection, and again every 2 s while a Labs is there", async () => {
    hoisted.fetchLabs.mockResolvedValue(
      info({ state: "not-signed-in", message: "Sign in" }),
    );
    render(<Probe />);
    await settle();
    expect(view?.drive).toEqual({ state: "not-signed-in", message: "Sign in" });
    expect(view?.labsUrl).toBe(LABS);
    expect(hoisted.fetchLabs).toHaveBeenCalledTimes(1);

    hoisted.fetchLabs.mockResolvedValue(
      info({ state: "live", driveId: "d1", url: `${LABS}/d/d1` }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    });
    await settle();
    expect(hoisted.fetchLabs).toHaveBeenCalledTimes(2);
    expect(view?.drive?.state).toBe("live");
    // The drive's own address, once Labs admitted it.
    expect(view?.labsUrl).toBe(`${LABS}/d/d1`);
  });

  it("stops reading when no Labs is announced", async () => {
    hoisted.fetchLabs.mockResolvedValue({
      kind: "none",
      drive: { state: "no-labs" },
    });
    render(<Probe />);
    await settle();
    expect(view?.drive).toEqual({ state: "no-labs" });
    expect(view?.labsUrl).toBeUndefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    });
    expect(hoisted.fetchLabs).toHaveBeenCalledTimes(1);
  });

  it("asks the Cli to connect and shows where it ends", async () => {
    hoisted.fetchLabs.mockResolvedValue(
      info({ state: "error", message: "Vetra Labs cannot be reached." }),
    );
    hoisted.connectLabsDrive.mockResolvedValue({
      state: "approval-pending",
      link: "https://renown.acme.example/console?session=s1",
      code: "s1",
      driveId: "d1",
      url: `${LABS}/d/d1`,
    });
    render(<Probe />);
    await settle();
    act(() => view?.connect());
    await settle();
    expect(hoisted.connectLabsDrive).toHaveBeenCalledTimes(1);
    expect(view?.drive).toMatchObject({
      state: "approval-pending",
      code: "s1",
    });
    expect(view?.busy).toBe(false);
  });

  it("keeps a refusal in plain words", async () => {
    hoisted.fetchLabs.mockRejectedValue(
      new Error("Sign in as the Studio owner to do this."),
    );
    render(<Probe />);
    await settle();
    expect(view?.error).toBe("Sign in as the Studio owner to do this.");
    expect(view?.drive).toBeNull();
  });
});
