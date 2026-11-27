/**
 * The bearer of the agent's MCP endpoints (F3g): `mcpBearer` hands the
 * preview's bearer the endpoint's URL and the `aud` clint names for it, so
 * the bearer names the host it goes to, and none on an older host's retry.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Endpoint = { url: string; serviceId: string; aud?: string | false };
type McpBearer = (endpoint: Endpoint) => Promise<string | undefined>;

const mainTools: Array<() => Promise<unknown>> = [];
let mcpBearer: McpBearer | undefined;
const previewToken = vi.fn(
  async (_workdir: string, _config: unknown, target: { url: string; aud?: string | false }) =>
    `bearer for ${String(target.aud ?? target.url)}`,
);

class FakeAgent {
  constructor(opts: { id: string; tools?: () => Promise<unknown> }) {
    if (opts.id === "vetra-agent" && opts.tools) mainTools.push(opts.tools);
  }
  __setLogger() {}
}

vi.doMock("@mastra/core/agent", () => ({ Agent: FakeAgent }));
vi.doMock("@mastra/core/processors", () => ({ TokenLimiterProcessor: class {} }));
vi.doMock("@mastra/mcp", () => ({ MCPClient: class {} }));
vi.doMock("@powerhousedao/clint/mastra", () => ({
  createMastraHelpers: () => ({
    createMemory: async () => ({}),
    getAgentInstructions: () => "",
    getTools: async (o: { mcpBearer?: McpBearer }) => {
      mcpBearer ??= o.mcpBearer;
      return {};
    },
    createWorkspace: async () => ({}),
    wrapAgent: (a: unknown) => a,
  }),
}));
vi.doMock("../../src/helpers/reactor-project-preview.js", () => ({
  getPreviewAuthToken: previewToken,
}));

const { createAgent } = await import("../../src/agents/agent.js");

describe("the agent's MCP bearer", () => {
  let workdir: string;
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), "vetra-mcp-bearer-"));
    fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw new Error("offline");
    });
  });
  afterEach(() => {
    fetchSpy.mockRestore();
    rmSync(workdir, { recursive: true, force: true });
  });

  it("names the host of the endpoint it goes to", async () => {
    const config = {
      model: "anthropic/claude-sonnet-4.6",
      memoryModel: "anthropic/claude-haiku-4.5",
      llmAllowDataCollection: false,
      agentLogging: false,
      openrouterApiKey: "sk-or-v1-cfg",
    };
    const ctx = {
      config,
      context: { log: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() } },
      workdir,
    };
    await createAgent(ctx as never);
    await mainTools.at(-1)?.();
    expect(mcpBearer).toBeDefined();

    const endpoint = { url: "http://127.0.0.1:4100/mcp", serviceId: "reactor-project" };
    expect(await mcpBearer!({ ...endpoint, aud: "127.0.0.1:4100" })).toBe("bearer for 127.0.0.1:4100");
    expect(previewToken).toHaveBeenLastCalledWith(workdir, config, {
      url: endpoint.url,
      aud: "127.0.0.1:4100",
    });
    // A host older than 6.4 refused the one that named it: the retry names none.
    await mcpBearer!({ ...endpoint, aud: false });
    expect(previewToken).toHaveBeenLastCalledWith(workdir, config, { url: endpoint.url, aud: false });
    // No aud asked: the endpoint's URL, whose authority a host matches.
    expect(await mcpBearer!(endpoint)).toBe(`bearer for ${endpoint.url}`);
  });
});
