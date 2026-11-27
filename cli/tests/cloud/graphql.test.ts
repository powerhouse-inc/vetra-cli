import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BearerTarget } from "@powerhousedao/reactor-browser";
import { bearerAudiences, BEARER_AUDIENCE_CLAIM } from "@renown/sdk/bearer-audience";
import { testCaller, type TestCaller } from "@renown/sdk/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createReactorClient, fetchMyEnvironments } from "../../../cloud-client/index.js";
import { bearerHost } from "../auth/bearer-hosts.js";

const ENDPOINT = "https://switchboard.example/graphql";
const tok = async () => "tok";

const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
});

describe("fetchMyEnvironments", () => {
  it("posts the scope variable + bearer token and returns myEnvironments", async () => {
    const envs = [
      {
        id: "1",
        name: "A",
        subdomain: "a",
        customDomain: null,
        status: "READY",
        owner: "0x1",
        createdBy: null,
      },
    ];
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => ({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({ data: { myEnvironments: envs } }),
    }));
    global.fetch = fetchMock as never;

    const result = await fetchMyEnvironments(ENDPOINT, "MINE", tok);
    expect(result).toEqual(envs);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(ENDPOINT);
    const body = JSON.parse(init.body as string) as {
      variables: unknown;
    };
    expect(body.variables).toEqual({ scope: "MINE" });
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer tok",
    );
  });

  it("surfaces the first GraphQL error message", async () => {
    global.fetch = (async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({ errors: [{ message: "nope" }] }),
    })) as never;
    await expect(fetchMyEnvironments(ENDPOINT, "MINE", tok)).rejects.toThrow(
      "nope",
    );
  });

  it("throws on a non-ok HTTP response", async () => {
    global.fetch = (async () => ({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: async () => ({}),
    })) as never;
    await expect(fetchMyEnvironments(ENDPOINT, "MINE", null)).rejects.toThrow(
      /401/,
    );
  });
});

describe("the cloud clients' bearers (F3g)", () => {
  let dataDir: string;
  let caller: TestCaller;
  /** Real bearers of a session, for the host each request names. */
  const provider = (target?: BearerTarget) => caller.bearer(target ? { aud: target.aud } : {});
  const answer = (body: string) =>
    body.includes("myEnvironments")
      ? { data: { myEnvironments: [] } }
      : { data: { findDocuments: { items: [], hasNextPage: false, hasPreviousPage: false, cursor: null } } };
  const findDocuments = (url: string) =>
    createReactorClient(url, provider).FindDocuments({
      search: { type: "powerhouse/document-drive" },
      paging: { limit: 1 },
    });

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "vetra-cloud-bearers-"));
    caller = await testCaller({ dataDir });
  });
  afterAll(() => {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(caller.home, { recursive: true, force: true });
  });
  afterEach(() => bearerAudiences.clear());

  it("name the host: a 6.4 switchboard takes them, and refuses one that names none", async () => {
    const host = await bearerHost("f3g", answer);
    try {
      const url = `${host.origin}/graphql`;
      await expect(fetchMyEnvironments(url, "MINE", () => caller.bearer({ aud: false }))).rejects.toThrow(/401/);
      expect(host.seen.at(-1)).toMatchObject({ verdict: "refused", reason: "audience-missing" });

      expect(await fetchMyEnvironments(url, "MINE", provider)).toEqual([]);
      await findDocuments(url);
      expect(host.seen.slice(1)).toMatchObject([
        { verdict: "taken", claims: { aud: host.authority } },
        { verdict: "taken", claims: { aud: host.authority } },
      ]);
    } finally {
      await host.close();
    }
  });

  it("go once more without aud to a switchboard that verifies as 6.3 does", async () => {
    for (const call of [
      (url: string) => fetchMyEnvironments(url, "MINE", provider),
      findDocuments,
    ]) {
      const host = await bearerHost("pre-f3g", answer);
      try {
        await call(`${host.origin}/graphql`);
        expect(host.seen.map((s) => s.verdict)).toEqual(["refused", "taken"]);
        expect(host.seen[0]?.claims?.aud).toBe(host.authority);
        const retry = host.seen[1]?.claims ?? {};
        expect(retry.aud).toBeUndefined();
        expect(retry[BEARER_AUDIENCE_CLAIM]).toBe(1);
        // A bearer that names no host lives a minute at most.
        expect(Number(retry.exp) - Date.now() / 1000).toBeLessThanOrEqual(60);
      } finally {
        await host.close();
        bearerAudiences.clear();
      }
    }
  });
});
