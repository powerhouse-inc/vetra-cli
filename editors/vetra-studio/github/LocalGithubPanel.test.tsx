// @vitest-environment happy-dom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  GithubAccounts,
  GithubLocalState,
} from "../hooks/preview-server-client.js";
import { expectNoForbiddenWords } from "../test-utils/forbiddenWords.js";
import { button, click, render } from "../test-utils/render.js";
import { GithubConnectionProvider } from "./GithubConnection.js";
import { LocalGithubPanel } from "./LocalGithubPanel.js";

const hoisted = vi.hoisted(() => {
  const answers: { state: GithubLocalState; accounts: GithubAccounts } = {
    state: { kind: "not-connected" },
    accounts: { installations: [], installUrl: "" },
  };
  return {
    ...answers,
    fetchGithubState: vi.fn<() => Promise<GithubLocalState>>(),
    fetchGithubAccounts: vi.fn<() => Promise<GithubAccounts>>(),
    startGithubConnect: vi.fn(),
    chooseGithubRepository: vi.fn(),
    pushToGithub: vi.fn(),
    disconnectGithub: vi.fn(),
    cancelGithubConnect: vi.fn(),
  };
});

vi.mock("../hooks/preview-server-client.js", () => ({
  fetchGithubState: () => hoisted.fetchGithubState(),
  fetchGithubAccounts: () => hoisted.fetchGithubAccounts(),
  startGithubConnect: hoisted.startGithubConnect,
  cancelGithubConnect: hoisted.cancelGithubConnect,
  disconnectGithub: hoisted.disconnectGithub,
  chooseGithubRepository: hoisted.chooseGithubRepository,
  pushToGithub: hoisted.pushToGithub,
}));

async function mount(state: GithubLocalState): Promise<HTMLElement> {
  hoisted.state = state;
  const container = render(<LocalGithubPanel />);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return container;
}

const connected = {
  kind: "connected" as const,
  login: "octocat",
  suggestedName: "pizza-plaza",
  installUrl: "https://github.com/apps/vetra-studio/installations/new",
};

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.fetchGithubState
    .mockReset()
    .mockImplementation(() => Promise.resolve(hoisted.state));
  hoisted.fetchGithubAccounts
    .mockReset()
    .mockImplementation(() => Promise.resolve(hoisted.accounts));
  hoisted.accounts = {
    installations: [],
    installUrl: "https://github.com/apps/vetra-studio/installations/new",
  };
  hoisted.startGithubConnect.mockResolvedValue({
    kind: "waiting",
    userCode: "ABCD-1234",
    verificationUri: "https://github.com/login/device",
    expiresAt: "2026-12-10T12:15:00.000Z",
  });
  hoisted.chooseGithubRepository.mockResolvedValue(connected);
  hoisted.pushToGithub.mockResolvedValue({ ok: true, sha: "3f2a9c1d" });
  hoisted.disconnectGithub.mockResolvedValue({ kind: "not-connected" });
  hoisted.cancelGithubConnect.mockResolvedValue({ kind: "not-connected" });
});

describe("Settings → GitHub in a local Studio", () => {
  it("shows Connect when not connected", async () => {
    const view = await mount({ kind: "not-connected" });
    expect(view.textContent).toContain("Not connected.");
    click(button(view, "Connect"));
    expect(hoisted.startGithubConnect).toHaveBeenCalledTimes(1);
    expectNoForbiddenWords(view);
  });

  it("shows the code to enter while waiting", async () => {
    const view = await mount({
      kind: "waiting",
      userCode: "ABCD-1234",
      verificationUri: "https://github.com/login/device",
      expiresAt: "2026-12-10T12:15:00.000Z",
    });
    expect(view.textContent).toContain(
      "Enter ABCD-1234 at github.com/login/device",
    );
    const open = Array.from(view.querySelectorAll("a")).find((a) =>
      a.textContent.includes("Open GitHub"),
    );
    expect(open?.getAttribute("href")).toBe("https://github.com/login/device");
    click(button(view, "Cancel"));
    expect(hoisted.cancelGithubConnect).toHaveBeenCalledTimes(1);
    expectNoForbiddenWords(view);
  });

  it("offers a private repository in an installed account", async () => {
    hoisted.accounts = {
      installations: [
        { id: 7, login: "acme", type: "Organization", selected: false },
      ],
      installUrl: "https://github.com/apps/vetra-studio/installations/new",
    };
    const view = await mount(connected);
    expect(view.textContent).toContain("Signed in as octocat.");
    expect(view.textContent).toContain("pizza-plaza");
    const select = view.querySelector("select");
    expect(Array.from(select?.options ?? []).map((o) => o.value)).toEqual([
      "acme",
    ]);
    expect(button(view, "Install on another account")).toBeDefined();
    click(button(view, "Create"));
    expect(hoisted.chooseGithubRepository).toHaveBeenCalledWith({
      owner: "acme",
    });
    expectNoForbiddenWords(view);
  });

  it("offers the existing origin", async () => {
    const view = await mount({
      ...connected,
      origin: { owner: "acme", name: "pizza-plaza" },
    });
    expect(view.textContent).toContain("Use github.com/acme/pizza-plaza");
    click(button(view, "Use"));
    expect(hoisted.chooseGithubRepository).toHaveBeenCalledWith({
      useOrigin: true,
    });
  });

  it("says plainly when the project's origin is SSH or another host", async () => {
    const view = await mount({ ...connected, otherOrigin: true });
    expect(view.textContent).toContain(
      "This project's origin isn't on github.com; Studio leaves it as it is.",
    );
    expect(button(view, "Create")).toBeUndefined();
    expect(button(view, "Use")).toBeUndefined();
  });

  it("pushes and shows where the code is saved", async () => {
    const repository = {
      owner: "acme",
      name: "pizza-plaza",
      url: "https://github.com/acme/pizza-plaza",
    };
    const view = await mount({
      ...connected,
      repository,
      origin: { owner: "acme", name: "pizza-plaza" },
    });
    expect(view.textContent).toContain("Saved to github.com/acme/pizza-plaza");
    expect(view.textContent).toContain(
      "Disconnect signs GitHub out of Studio on this computer.",
    );
    const revoke = Array.from(view.querySelectorAll("a")).find((a) =>
      a.textContent.includes("Revoke on GitHub"),
    );
    expect(revoke?.getAttribute("href")).toBe(
      "https://github.com/settings/apps/authorizations",
    );
    expect(button(view, "Disconnect")).toBeDefined();
    click(button(view, "Push"));
    expect(hoisted.pushToGithub).toHaveBeenCalledTimes(1);
    expectNoForbiddenWords(view);
  });

  it("says when GitHub refuses the push", async () => {
    const repository = {
      owner: "acme",
      name: "pizza-plaza",
      url: "https://github.com/acme/pizza-plaza",
    };
    hoisted.pushToGithub.mockResolvedValue({
      ok: false,
      error: "GitHub has changes Studio doesn't have yet.",
    });
    const view = await mount({
      ...connected,
      repository,
      origin: { owner: "acme", name: "pizza-plaza" },
    });
    click(button(view, "Push"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(view.querySelector('[role="alert"]')?.textContent).toBe(
      "GitHub has changes Studio doesn't have yet.",
    );
  });

  it("says when the Studio has no GitHub App client id", async () => {
    const view = await mount({ kind: "unavailable", reason: "no-client-id" });
    expect(view.textContent).toContain(
      "GitHub isn't set up for this Studio: no GitHub App client id (VETRA_LOCAL_GITHUB_CLIENT_ID).",
    );
  });

  it("keeps checking for the code after a failed request", async () => {
    vi.useFakeTimers();
    try {
      hoisted.fetchGithubState
        .mockResolvedValueOnce({
          kind: "waiting",
          userCode: "ABCD-1234",
          verificationUri: "https://github.com/login/device",
          expiresAt: "2026-12-10T12:15:00.000Z",
        })
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce({
          ...connected,
          origin: { owner: "acme", name: "pizza-plaza" },
        });
      const view = render(<LocalGithubPanel />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(view.textContent).toContain("Enter ABCD-1234");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(view.textContent).toContain("Signed in as octocat.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens the install page even when the accounts never loaded", async () => {
    hoisted.fetchGithubAccounts.mockImplementation(() =>
      Promise.reject(new Error("offline")),
    );
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const view = await mount(connected);
    click(button(view, "Install on another account"));
    expect(open).toHaveBeenCalledWith(
      "https://github.com/apps/vetra-studio/installations/new",
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });

  it("two GitHub views share one connection", async () => {
    hoisted.state = { kind: "not-connected" };
    const view = render(
      <GithubConnectionProvider>
        <section data-view="settings">
          <LocalGithubPanel />
        </section>
        <section data-view="editor">
          <LocalGithubPanel />
        </section>
      </GithubConnectionProvider>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(hoisted.fetchGithubState).toHaveBeenCalledTimes(1);
    click(
      button(
        view.querySelector('[data-view="settings"]') as HTMLElement,
        "Connect",
      ),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    for (const where of ["settings", "editor"]) {
      expect(
        view.querySelector(`[data-view="${where}"]`)?.textContent,
      ).toContain("Enter ABCD-1234");
    }
  });

  it("offers Use and Create when package.json names a repository and there is no origin", async () => {
    hoisted.accounts = {
      installations: [
        { id: 7, login: "acme", type: "Organization", selected: false },
      ],
      installUrl: "https://github.com/apps/vetra-studio/installations/new",
    };
    const view = await mount({
      ...connected,
      declared: { owner: "acme", name: "pizza-plaza" },
    });
    expect(view.textContent).toContain("Use github.com/acme/pizza-plaza");
    expect(button(view, "Use")).toBeDefined();
    expect(button(view, "Create")).toBeDefined();
  });
});
