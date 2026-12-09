import { describe, expect, it, vi } from "vitest";
import { findLabs } from "../../src/labs/find-labs.js";

const RENOWN = "https://renown.acme.example";
const ENDPOINT = "https://renown.acme.example/graphql";
const STATS = "https://renown.acme.example/graphql/renown-stats";
const LINK = "https://acme.example/.well-known/powerhouse.json";

const found = () => Promise.resolve({ endpoint: ENDPOINT, answered: true });

type Profile = { appDid: string; name?: string; links: { id: string; url: string }[] };

/** Renown's profile pages and what each link answers. */
function server(pages: Profile[][], links: Partial<Record<string, (init?: RequestInit) => Promise<Response>>>) {
  const calls: string[] = [];
  const fetch = vi.fn((input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url === STATS) {
      const body = JSON.parse(String(init?.body)) as { variables: { after?: string } };
      const index = body.variables.after ? Number(body.variables.after) : 0;
      const next = index + 1 < pages.length ? String(index + 1) : null;
      return Promise.resolve(Response.json({ data: { appProfiles: { items: pages[index] ?? [], next } } }));
    }
    const answer = links[url];
    return answer ? answer(init) : Promise.reject(new TypeError(`no route ${url}`));
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

const discovery = (o: { renown?: unknown; labs?: unknown; packageRegistry?: string } = {}) => () =>
  Promise.resolve(
    Response.json({
      version: 1,
      packageRegistry: o.packageRegistry ?? "https://registry.acme.example",
      renown: o.renown ?? ["https://Renown.Acme.Example/"],
      labs: o.labs ?? "https://acme.example",
    }),
  );
const labsProfile = (appDid = "did:key:labs", url = LINK): Profile => ({
  appDid,
  name: "Vetra Labs",
  links: [{ id: "service-discovery", url }],
});

describe("findLabs", () => {
  it("finds the Labs whose discovery file names this Renown back", async () => {
    const { fetch } = server([[labsProfile(), { appDid: "did:key:other", links: [] }]], { [LINK]: discovery() });
    expect(await findLabs(RENOWN, { fetch, discover: found })).toMatchObject({
      kind: "found",
      renownUrl: RENOWN,
      labs: "https://acme.example",
      packageRegistry: "https://registry.acme.example",
      appDid: "did:key:labs",
    });
  });

  it("refuses a file that names another Renown", async () => {
    const { fetch } = server([[labsProfile()]], { [LINK]: discovery({ renown: ["https://renown.other.example"] }) });
    const result = await findLabs(RENOWN, { fetch, discover: found });
    expect(result).toMatchObject({ kind: "none", reason: "no-labs" });
    expect(result.kind === "none" && result.refused?.[0]?.why).toBe("names-another-renown");
  });

  it("refuses a link that is not a discovery file", async () => {
    const html = "https://acme.example/page";
    const bare = "https://acme.example/bare.json";
    const { fetch } = server([[labsProfile("did:key:a", html), labsProfile("did:key:b", bare)]], {
      [html]: () => Promise.resolve(new Response("<html></html>", { headers: { "content-type": "text/html" } })),
      [bare]: () => Promise.resolve(Response.json({ version: 1 })),
    });
    const result = await findLabs(RENOWN, { fetch, discover: found });
    expect(result.kind === "none" && result.refused?.map((r) => r.why)).toEqual(["not-discovery", "not-discovery"]);
  });

  it("refuses a link that cannot be reached", async () => {
    const { fetch } = server([[labsProfile()]], { [LINK]: () => Promise.reject(new TypeError("offline")) });
    const result = await findLabs(RENOWN, { fetch, discover: found });
    expect(result.kind === "none" && result.refused?.[0]?.why).toBe("unreachable");
  });

  it("names several Labs and uses none", async () => {
    const second = "https://beta.example/.well-known/powerhouse.json";
    const { fetch } = server([[labsProfile(), labsProfile("did:key:beta", second)]], {
      [LINK]: discovery(),
      [second]: discovery({ labs: "https://beta.example" }),
    });
    const result = await findLabs(RENOWN, { fetch, discover: found });
    expect(result.kind).toBe("several");
    expect(result.kind === "several" && result.candidates.map((c) => c.labs).sort()).toEqual([
      "https://acme.example",
      "https://beta.example",
    ]);
  });

  it("counts one Labs registered twice once", async () => {
    const { fetch } = server([[labsProfile("did:key:one"), labsProfile("did:key:two")]], { [LINK]: discovery() });
    expect((await findLabs(RENOWN, { fetch, discover: found })).kind).toBe("found");
  });

  it("reads every page and says when it stopped", async () => {
    const empty: Profile[] = [{ appDid: "did:key:x", links: [] }];
    const three = server([empty, empty, [labsProfile()]], { [LINK]: discovery() });
    expect(await findLabs(RENOWN, { fetch: three.fetch, discover: found })).toMatchObject({ kind: "found" });
    const eleven = server(Array.from({ length: 11 }, () => empty), {});
    const result = await findLabs(RENOWN, { fetch: eleven.fetch, discover: found });
    expect(result).toMatchObject({ kind: "none", reason: "no-labs", truncated: true });
  });

  it("reports a Renown that cannot be reached", async () => {
    const { fetch } = server([], {});
    const result = await findLabs(RENOWN, { fetch, discover: () => Promise.resolve({ answered: false }) });
    expect(result).toMatchObject({ kind: "unreachable", renownUrl: RENOWN });
  });

  it("skips a public Renown and a project without one, asking nothing", async () => {
    const { fetch, calls } = server([], {});
    const discover = vi.fn(found);
    expect(await findLabs("https://www.renown.id", { fetch, discover })).toEqual({
      kind: "none",
      reason: "public-renown",
      renownUrl: "https://www.renown.id",
    });
    expect(await findLabs(undefined, { fetch, discover })).toEqual({ kind: "none", reason: "no-renown" });
    expect(calls).toEqual([]);
    expect(discover).not.toHaveBeenCalled();
  });
  it("reads the links side by side, and stops waiting at the budget", async () => {
    const stale = ["https://s1.example/x.json", "https://s2.example/x.json", "https://s3.example/x.json"];
    const signals: AbortSignal[] = [];
    // A stale registration whose address never answers until the request is aborted.
    const blackhole = (init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init!.signal!;
        signals.push(signal);
        signal.addEventListener("abort", () => reject(signal.reason as Error));
      });
    const { fetch } = server([[...stale.map((u, i) => labsProfile(`did:key:stale${i}`, u)), labsProfile()]], {
      ...Object.fromEntries(stale.map((u) => [u, blackhole])),
      [LINK]: discovery(),
    });
    const result = await findLabs(RENOWN, { fetch, discover: found, budgetMs: 300 });
    expect(result).toMatchObject({ kind: "found", labs: "https://acme.example" });
    expect(signals).toHaveLength(3);
    expect(signals.every((s) => s.aborted)).toBe(true);
  });

  it("gives up the Renown's profile read at the budget", async () => {
    let stats: AbortSignal | undefined;
    const fetch = ((_input: string | URL, init?: RequestInit) => {
      stats = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error)),
      );
    }) as typeof globalThis.fetch;
    const result = await findLabs(RENOWN, { fetch, discover: found, budgetMs: 100 });
    expect(result).toMatchObject({ kind: "unreachable", error: "no answer within 0.1 s" });
    expect(stats?.aborted).toBe(true);
  });

  it("skips a malformed profile or link and keeps looking", async () => {
    const { fetch } = server([[{ appDid: "did:key:bad", links: [null as never] }, null as never, labsProfile()]], {
      [LINK]: discovery(),
    });
    expect(await findLabs(RENOWN, { fetch, discover: found })).toMatchObject({ kind: "found" });
  });

  it("reads only web links, and only a Labs at its link's own address", async () => {
    const data = `data:application/json,${encodeURIComponent(
      JSON.stringify({ version: 1, renown: [RENOWN], labs: "https://labs.attacker.example" }),
    )}`;
    const elsewhere = "https://files.example/.well-known/powerhouse.json";
    const { fetch, calls } = server(
      [[labsProfile("did:key:data", data), labsProfile("did:key:elsewhere", elsewhere)]],
      { [elsewhere]: discovery({ labs: "https://labs.attacker.example" }) },
    );
    const result = await findLabs(RENOWN, { fetch, discover: found });
    expect(result).toMatchObject({ kind: "none", reason: "no-labs" });
    expect(result.kind === "none" && result.refused?.map((r) => r.why)).toEqual(["not-discovery", "labs-elsewhere"]);
    expect(calls).not.toContain(data);
  });
});
