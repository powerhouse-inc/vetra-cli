// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { LabsDriveState } from "../hooks/preview-server-client.js";
import { LabsDriveIndicator } from "../shell/LabsDriveIndicator.js";
import { button, click, render } from "../test-utils/render.js";
import {
  expectNoForbiddenWords,
  forbiddenWordsIn,
} from "../test-utils/forbiddenWords.js";
import {
  APPROVE_AT_RENOWN,
  LabsDrivePanel,
  OPEN_IN_LABS,
} from "./LabsDrivePanel.js";
import {
  LINK_OPEN_FOR,
  UNUSABLE_APPROVAL,
  WAITING_FOR_STUDIO,
} from "./labsDriveCopy.js";
import type { LabsDriveView } from "./useLabsDrive.js";

const LABS = "https://labs.acme.example";
const DRIVE = { driveId: "d1", url: `${LABS}/d/d1` };
/** A service's own words: they may name what the main path never does. */
const SERVICE_TEXT =
  'Cannot query field "syncSessionStatus" on type "Query" (the switchboard package is older)';

function view(
  drive: LabsDriveState | null,
  o: Partial<LabsDriveView> = {},
): LabsDriveView {
  return {
    info: null,
    drive,
    labsUrl: drive && "url" in drive ? drive.url : LABS,
    error: null,
    waiting: false,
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
  {
    state: "owned-elsewhere",
    message: "Someone else registered this app at your company's Renown.",
    detail: SERVICE_TEXT,
  },
  {
    state: "approval-pending",
    link: "https://renown.acme.example/console?session=s1",
    code: "s1",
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
  {
    state: "error",
    message: "Vetra Labs cannot be reached.",
    detail: SERVICE_TEXT,
    ...DRIVE,
  },
  {
    state: "approval-pending",
    link: "https://renown.acme.example/console?session=s2",
    again: true,
    detail: SERVICE_TEXT,
    ...DRIVE,
  },
  {
    state: "live",
    renewal: { endsAt: "2026-12-20T00:00:00.000Z" },
    ...DRIVE,
  },
];

const linkNamed = (container: HTMLElement, text: string) =>
  Array.from(container.querySelectorAll("a")).find(
    (a) => a.textContent === text,
  );

/** The panel as it opens: the folded details left out. */
function mainPath(container: HTMLElement): HTMLElement {
  const copy = container.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("details").forEach((d) => d.remove());
  return copy;
}

describe("Settings › Vetra Labs", () => {
  it("shows the approval link, its code and how long it stays open", () => {
    const container = render(<LabsDrivePanel view={view(EVERY[3])} />);
    expect(linkNamed(container, APPROVE_AT_RENOWN)?.getAttribute("href")).toBe(
      "https://renown.acme.example/console?session=s1",
    );
    expect(container.textContent).toContain("Code s1");
    expect(container.textContent).toContain(LINK_OPEN_FOR);
    expect(container.textContent).not.toContain(UNUSABLE_APPROVAL);
  });

  it("asks to approve again, and says why Renown's answer was not kept", () => {
    const container = render(<LabsDrivePanel view={view(EVERY[8])} />);
    expect(container.textContent).toContain(
      "The sync's approval at Renown ended: approve it again",
    );
    expect(container.textContent).toContain(UNUSABLE_APPROVAL);
    expect(container.querySelector("details")?.textContent).toContain(
      SERVICE_TEXT,
    );
  });

  it("says when the approval ends while Renown cannot renew it", () => {
    const container = render(<LabsDrivePanel view={view(EVERY[9])} />);
    expect(container.textContent).toContain("Approval ends ");
    expect(container.textContent).toContain(
      "renewal is not possible yet, approve again after it ends.",
    );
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

  it("keeps what a service said folded under Details", () => {
    const container = render(<LabsDrivePanel view={view(EVERY[7])} />);
    const details = container.querySelector("details");
    expect(details?.hasAttribute("open")).toBe(false);
    expect(details?.textContent).toContain(SERVICE_TEXT);
    expect(mainPath(container).textContent).not.toContain(SERVICE_TEXT);
  });

  it("lists the changes that did not reach Vetra Labs", () => {
    const container = render(<LabsDrivePanel view={view(EVERY[6])} />);
    expect(container.textContent).toContain(
      "2 change(s) of this drive did not reach Vetra Labs.",
    );
    expect(container.querySelector("details")?.textContent).toContain(
      "doc-1: not allowed",
    );
  });

  it("waits quietly while Studio does not answer", () => {
    const container = render(
      <LabsDrivePanel view={view(null, { waiting: true })} />,
    );
    expect(container.textContent).toBe(WAITING_FOR_STUDIO);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("uses no word the customer never sees, in any state", () => {
    for (const drive of EVERY) {
      expectNoForbiddenWords(
        mainPath(render(<LabsDrivePanel view={view(drive)} />)),
      );
      expectNoForbiddenWords(render(<LabsDriveIndicator drive={drive} />));
      expectNoForbiddenWords(
        render(<LabsDriveIndicator drive={drive} onOpen={() => {}} />),
      );
    }
    // The fixtures' service words would be caught on the main path.
    expect(forbiddenWordsIn(SERVICE_TEXT)).not.toEqual([]);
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

  it("opens Settings when clicked; the live region holds no button", () => {
    const onOpen = vi.fn();
    const container = render(
      <LabsDriveIndicator drive={EVERY[5]} onOpen={onOpen} />,
    );
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toBe("Sync live");
    expect(status?.querySelector("button")).toBeNull();
    const open = button(container, "Sync live");
    expect(open?.getAttribute("aria-label")).toBe(
      "Sync live: open Vetra Labs in Settings",
    );
    click(open);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
