// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { LabsDriveState } from "../hooks/preview-server-client.js";
import { LabsDriveIndicator } from "../shell/LabsDriveIndicator.js";
import { button, click, render } from "../test-utils/render.js";
import { expectNoForbiddenWords } from "../test-utils/forbiddenWords.js";
import {
  APPROVE_AT_RENOWN,
  LabsDrivePanel,
  OPEN_IN_LABS,
} from "./LabsDrivePanel.js";
import type { LabsDriveView } from "./useLabsDrive.js";

const LABS = "https://labs.acme.example";
const DRIVE = { driveId: "d1", url: `${LABS}/d/d1` };

function view(
  drive: LabsDriveState | null,
  o: Partial<LabsDriveView> = {},
): LabsDriveView {
  return {
    info: null,
    drive,
    labsUrl: drive && "url" in drive ? drive.url : LABS,
    error: null,
    busy: false,
    connect: vi.fn(),
    ...o,
  };
}

const EVERY: LabsDriveState[] = [
  {
    state: "not-signed-in",
    renownUrl: "https://renown.acme.example",
    message:
      "Sign in with `ph login --renown-url https://renown.acme.example` to connect.",
  },
  { state: "registering" },
  { state: "owned-elsewhere", message: "The app is registered already" },
  {
    state: "approval-pending",
    link: "https://renown.acme.example/console?session=s1",
    code: "s1",
    expiresAt: "2026-12-12T18:30:00.000Z",
    ...DRIVE,
  },
  { state: "connecting", ...DRIVE },
  { state: "live", lastSyncedAt: "2026-12-12T18:00:00.000Z", ...DRIVE },
  {
    state: "dead-letters",
    count: 2,
    letters: [
      {
        documentId: "doc-1",
        errorType: "FORBIDDEN",
        errorMessage: "not allowed",
      },
    ],
    ...DRIVE,
  },
  { state: "error", message: "Vetra Labs cannot be reached.", ...DRIVE },
];

const linkNamed = (container: HTMLElement, text: string) =>
  Array.from(container.querySelectorAll("a")).find(
    (a) => a.textContent === text,
  );

describe("Settings › Vetra Labs", () => {
  it("shows the approval link and its code while one waits", () => {
    const container = render(<LabsDrivePanel view={view(EVERY[3])} />);
    expect(linkNamed(container, APPROVE_AT_RENOWN)?.getAttribute("href")).toBe(
      "https://renown.acme.example/console?session=s1",
    );
    expect(container.textContent).toContain("Code s1");
  });

  it("asks for ph login, with no Connect, until there is one", () => {
    const container = render(<LabsDrivePanel view={view(EVERY[0])} />);
    expect(container.textContent).toContain(
      "ph login --renown-url https://renown.acme.example",
    );
    expect(button(container, "Connect")).toBeUndefined();
  });

  it("connects on request and opens the drive in Vetra Labs", () => {
    const v = view(EVERY[7]);
    const container = render(<LabsDrivePanel view={v} />);
    expect(container.textContent).toContain("Vetra Labs cannot be reached.");
    click(button(container, "Connect"));
    expect(v.connect).toHaveBeenCalledTimes(1);
    expect(linkNamed(container, OPEN_IN_LABS)?.getAttribute("href")).toBe(
      `${LABS}/d/d1`,
    );
  });

  it("lists the changes that did not reach Vetra Labs", () => {
    const container = render(<LabsDrivePanel view={view(EVERY[6])} />);
    expect(container.textContent).toContain(
      "2 change(s) of this drive did not reach Vetra Labs.",
    );
    expect(container.textContent).toContain("doc-1: not allowed");
  });

  it("uses no word the customer never sees, in any state", () => {
    for (const drive of EVERY) {
      expectNoForbiddenWords(render(<LabsDrivePanel view={view(drive)} />));
      expectNoForbiddenWords(render(<LabsDriveIndicator drive={drive} />));
    }
  });
});

describe("the top bar's word on Vetra Labs", () => {
  it("says each state, and nothing without a Labs", () => {
    const said = (drive: LabsDriveState) => {
      const el = render(<LabsDriveIndicator drive={drive} />).querySelector(
        '[role="status"]',
      );
      return el ? [el.getAttribute("data-labs-drive"), el.textContent] : null;
    };
    expect(said({ state: "no-labs" })).toBeNull();
    expect(said(EVERY[5])).toEqual(["live", "Sync live"]);
    expect(said(EVERY[3])).toEqual(["approval-pending", "Approve sync"]);
    expect(said(EVERY[4])).toEqual(["connecting", "Connecting to Vetra Labs…"]);
    expect(said(EVERY[6])).toEqual(["dead-letters", "Sync: 2 not delivered"]);
    expect(said(EVERY[0])).toEqual(["not-signed-in", "Vetra Labs: sign in"]);
  });

  it("opens Settings when clicked", () => {
    const onOpen = vi.fn();
    const container = render(
      <LabsDriveIndicator drive={EVERY[5]} onOpen={onOpen} />,
    );
    click(button(container, "Sync live"));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
