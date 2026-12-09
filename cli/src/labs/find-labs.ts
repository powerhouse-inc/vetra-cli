/**
 * Finds the company's Vetra Labs through its Renown. Labs registers itself in
 * its install's Renown as an app whose profile links (`service-discovery`) to
 * its discovery file, `{ version, packageRegistry, renown: [...], labs }`.
 * A Labs is accepted only if that file names the same Renown back and is
 * served from the Labs' own address (Labs serves it at
 * `https://<domain>/.well-known/powerhouse.json` for `labs: https://<domain>`).
 * Whoever may write profile links in that Renown is still trusted to name
 * the company's Labs: these checks keep out a stale or careless link, not a
 * writer who controls both ends. A failure is a result, never a throw.
 */
import { canonicalRenownUrl, sameRenown } from "@powerhousedao/shared/clis/identity";
import { discoverSwitchboard } from "@renown/sdk/node";
import { isPublicRenown } from "./project-renown.js";

export type LabsCandidate = { labs: string; packageRegistry?: string; appDid: string; name?: string };

export type LabsRefusal = {
  appDid: string;
  url: string;
  why: "unreachable" | "not-discovery" | "names-another-renown" | "labs-elsewhere";
};

export type LabsLookup =
  | ({ kind: "found"; renownUrl: string; truncated?: true } & LabsCandidate)
  | {
      kind: "none";
      reason: "no-renown" | "public-renown" | "no-labs" | "cloud-studio";
      renownUrl?: string;
      refused?: LabsRefusal[];
      truncated?: true;
    }
  | { kind: "several"; renownUrl: string; candidates: LabsCandidate[]; truncated?: true }
  | { kind: "unreachable"; renownUrl: string; error: string };

export interface FindLabsDeps {
  fetch?: typeof fetch;
  discover?: typeof discoverSwitchboard;
  /** The whole lookup's budget: every request still open then is aborted. */
  budgetMs?: number;
}

const DISCOVERY_LINK = "service-discovery";
const PAGE_SIZE = 50;
const MAX_PAGES = 10;
const DISCOVER_TIMEOUT_MS = 3000;
const LINK_TIMEOUT_MS = 5000;
const LINK_CONCURRENCY = 8;

type Profile = { appDid: string; name?: string | null; links?: ({ id: string; url: string } | null)[] | null };
type DiscoveryLink = { appDid: string; name?: string; url: string };

const isHttpUrl = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The company's Labs as `renownUrl` announces it; see {@link LabsLookup}. */
export async function findLabs(renownUrl: string | undefined, deps: FindLabsDeps = {}): Promise<LabsLookup> {
  if (!renownUrl) return { kind: "none", reason: "no-renown" };
  let renown: string;
  try {
    renown = canonicalRenownUrl(renownUrl);
  } catch (error) {
    return { kind: "unreachable", renownUrl, error: messageOf(error) };
  }
  if (isPublicRenown(renown)) return { kind: "none", reason: "public-renown", renownUrl: renown };
  const budgetMs = deps.budgetMs ?? 15_000;
  const budget = new AbortController();
  const timer = setTimeout(() => budget.abort(new Error(`no answer within ${budgetMs / 1000} s`)), budgetMs);
  try {
    return await lookup(renown, deps, budgetMs, budget.signal);
  } catch (error) {
    return { kind: "unreachable", renownUrl: renown, error: messageOf(error) };
  } finally {
    clearTimeout(timer);
  }
}

async function lookup(renown: string, deps: FindLabsDeps, budgetMs: number, signal: AbortSignal): Promise<LabsLookup> {
  const fetchFn = deps.fetch ?? fetch;
  const discover = deps.discover ?? discoverSwitchboard;
  const { endpoint } = await discover({ baseUrl: renown, timeoutMs: Math.min(DISCOVER_TIMEOUT_MS, budgetMs) });
  if (!endpoint) return { kind: "unreachable", renownUrl: renown, error: "its switchboard is not known" };
  signal.throwIfAborted();
  const { profiles, truncated } = await readProfiles(`${new URL(endpoint).origin}/graphql/renown-stats`, fetchFn, signal);
  // Once the profiles are read the Renown has answered: a link still open at
  // the budget is that link's failure, not the Renown's.
  const links = discoveryLinks(profiles);
  const verdicts = await mapLimit(links, LINK_CONCURRENCY, (link) => readDiscovery(link.url, renown, fetchFn, signal));
  const accepted = new Map<string, LabsCandidate>();
  const refused: LabsRefusal[] = [];
  links.forEach((link, i) => {
    const verdict = verdicts[i];
    if ("why" in verdict) {
      refused.push({ appDid: link.appDid, url: link.url, why: verdict.why });
      return;
    }
    const key = canonicalLabs(verdict.labs);
    if (!accepted.has(key)) {
      accepted.set(key, {
        labs: verdict.labs,
        ...(verdict.packageRegistry ? { packageRegistry: verdict.packageRegistry } : {}),
        appDid: link.appDid,
        ...(link.name ? { name: link.name } : {}),
      });
    }
  });
  const more = truncated ? { truncated: true as const } : {};
  const candidates = [...accepted.values()];
  if (candidates.length === 1) return { kind: "found", renownUrl: renown, ...candidates[0], ...more };
  if (candidates.length > 1) return { kind: "several", renownUrl: renown, candidates, ...more };
  return { kind: "none", reason: "no-labs", renownUrl: renown, ...(refused.length ? { refused } : {}), ...more };
}

/** The profiles' `service-discovery` links, in order; a malformed profile or link is skipped. */
function discoveryLinks(profiles: unknown[]): DiscoveryLink[] {
  const links: DiscoveryLink[] = [];
  for (const profile of profiles) {
    if (!profile || typeof profile !== "object") continue;
    const { appDid, name, links: own } = profile as Profile;
    if (typeof appDid !== "string" || !Array.isArray(own)) continue;
    for (const link of own) {
      if (link?.id !== DISCOVERY_LINK || typeof link.url !== "string") continue;
      links.push({ appDid, ...(typeof name === "string" && name ? { name } : {}), url: link.url });
    }
  }
  return links;
}

/** `fn` over `items`, at most `limit` at a time; results in the items' order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Every app profile, page by page; `truncated` when the last page read still had a next. */
async function readProfiles(
  statsUrl: string,
  fetchFn: typeof fetch,
  signal: AbortSignal,
): Promise<{ profiles: unknown[]; truncated: boolean }> {
  const query = `query ($limit: Int, $after: String) {
    appProfiles(limit: $limit, after: $after) { items { appDid name links { id url } } next }
  }`;
  const profiles: unknown[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetchFn(statsUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, variables: { limit: PAGE_SIZE, ...(after ? { after } : {}) } }),
      signal,
    });
    if (!res.ok) throw new Error(`renown-stats answered ${res.status}`);
    const body = (await res.json()) as {
      data?: { appProfiles?: { items?: unknown[] | null; next?: string | null } | null } | null;
      errors?: { message: string }[];
    } | null;
    if (body?.errors?.length) throw new Error(body.errors[0].message);
    const result = body?.data?.appProfiles;
    if (Array.isArray(result?.items)) profiles.push(...result.items);
    after = typeof result?.next === "string" ? result.next : null;
    if (!after) return { profiles, truncated: false };
  }
  return { profiles, truncated: true };
}

type Discovery = { labs: string; packageRegistry?: string };

/** The discovery file at `url`, accepted when it names `renown` back and its
 * Labs is at the link's own address. Only web links are read. */
async function readDiscovery(
  url: string,
  renown: string,
  fetchFn: typeof fetch,
  budget: AbortSignal,
): Promise<Discovery | { why: LabsRefusal["why"] }> {
  if (!isHttpUrl(url)) return { why: "not-discovery" };
  let body: unknown;
  try {
    const res = await fetchFn(url, {
      credentials: "omit",
      signal: AbortSignal.any([budget, AbortSignal.timeout(LINK_TIMEOUT_MS)]),
    });
    if (!res.ok) return { why: "unreachable" };
    try {
      body = await res.json();
    } catch {
      return { why: "not-discovery" };
    }
  } catch {
    return { why: "unreachable" };
  }
  const doc = body as { labs?: unknown; renown?: unknown; packageRegistry?: unknown } | null;
  if (!doc || !isHttpUrl(doc.labs) || !Array.isArray(doc.renown)) return { why: "not-discovery" };
  const namesBack = doc.renown.some((r) => typeof r === "string" && sameRenown(r, renown));
  if (!namesBack) return { why: "names-another-renown" };
  if (new URL(doc.labs).origin !== new URL(url).origin) return { why: "labs-elsewhere" };
  return {
    labs: doc.labs,
    ...(isHttpUrl(doc.packageRegistry) ? { packageRegistry: doc.packageRegistry } : {}),
  };
}

const canonicalLabs = (url: string) => {
  const parsed = new URL(url);
  return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/, "")}`;
};
