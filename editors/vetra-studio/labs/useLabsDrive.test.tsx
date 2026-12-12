// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "../test-utils/render.js";
import type {
  LabsDriveState,
  LabsInfo,
} from "../hooks/preview-server-client.js";
import {
  LOOKUP_POLL_MS,
  POLL_MS,
  SLOW_POLL_MS,
  useLabsDrive,
  type LabsDriveView,
} from "./useLabsDrive.js";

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

  it("keeps reading when Studio does not answer, every 10 s after three failures", async () => {
    hoisted.fetchLabs.mockRejectedValue(
      new Error("Sign in as the Studio owner to do this."),
    );
    render(<Probe />);
    await settle();
    expect(view?.drive).toBeNull();
    expect(view?.waiting).toBe(true);
    expect(view?.error).toBeNull();

    const advance = async (ms: number) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
      await settle();
    };
    await advance(POLL_MS);
    await advance(POLL_MS);
    expect(hoisted.fetchLabs).toHaveBeenCalledTimes(3);
    // Three failures in a row: the next read waits 10 s.
    await advance(POLL_MS);
    expect(hoisted.fetchLabs).toHaveBeenCalledTimes(3);
    hoisted.fetchLabs.mockResolvedValue(
      info({ state: "live", driveId: "d1", url: `${LABS}/d/d1` }),
    );
    await advance(SLOW_POLL_MS - POLL_MS);
    expect(hoisted.fetchLabs).toHaveBeenCalledTimes(4);
    expect(view?.drive?.state).toBe("live");
    expect(view?.waiting).toBe(false);
    // Answered again: every 2 s.
    await advance(POLL_MS);
    expect(hoisted.fetchLabs).toHaveBeenCalledTimes(5);
  });

  it("keeps the last answer when a read fails", async () => {
    hoisted.fetchLabs.mockResolvedValue(
      info({ state: "live", driveId: "d1", url: `${LABS}/d/d1` }),
    );
    render(<Probe />);
    await settle();
    hoisted.fetchLabs.mockRejectedValue(new Error("Failed to fetch"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    });
    await settle();
    expect(hoisted.fetchLabs).toHaveBeenCalledTimes(2);
    expect(view?.drive?.state).toBe("live");
    expect(view?.waiting).toBe(true);
  });

  it("reads again each minute while the company's Renown cannot be reached", async () => {
    hoisted.fetchLabs.mockResolvedValue({
      kind: "unreachable",
      renownUrl: "https://renown.acme.example",
      drive: { state: "no-labs" },
    });
    render(<Probe />);
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOOKUP_POLL_MS - 1);
    });
    expect(hoisted.fetchLabs).toHaveBeenCalledTimes(1);
    hoisted.fetchLabs.mockResolvedValue(
      info({ state: "approval-pending", link: "x", driveId: "d1", url: "u" }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await settle();
    expect(hoisted.fetchLabs).toHaveBeenCalledTimes(2);
    expect(view?.drive?.state).toBe("approval-pending");
  });
});
