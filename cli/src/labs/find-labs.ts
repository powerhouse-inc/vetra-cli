/**
 * Finds the company's Vetra Labs through its Renown. Labs registers itself in
 * its install's Renown as an app whose profile links (`service-discovery`) to
 * its discovery file, `{ version, packageRegistry, renown: [...], labs }`.
 * A Labs is accepted only if that file names the same Renown back: whoever
 * may write profile links there, only the company's own Labs is announced
 * by both sides. A failure is a result, never a throw.
 */
import { canonicalRenownUrl, sameRenown } from "@powerhousedao/shared/clis/identity";
import { discoverSwitchboard } from "@renown/sdk/node";
import { isPublicRenown } from "./project-renown.js";

export type LabsCandidate = { labs: string; packageRegistry?: string; appDid: string; name?: string };

export type LabsRefusal = {
  appDid: string;
  url: string;
  why: "unreachable" | "not-discovery" | "names-another-renown";
};

export type LabsLookup =
  | ({ kind: "found"; renownUrl: string; truncated?: true } & LabsCandidate)
  | {
      kind: "none";
      reason: "no-renown" | "public-renown" | "no-labs";
      renownUrl?: string;
      refused?: LabsRefusal[];
      truncated?: true;
    }
  | { kind: "several"; renownUrl: string; candidates: LabsCandidate[]; truncated?: true }
  | { kind: "unreachable"; renownUrl: string; error: string };

export interface FindLabsDeps {
  fetch?: typeof fetch;
  discover?: typeof discoverSwitchboard;
  /** The whole lookup's budget; running out reads as unreachable. */
  budgetMs?: number;
}

const DISCOVERY_LINK = "service-discovery";
const PAGE_SIZE = 50;
const MAX_PAGES = 10;
const LINK_TIMEOUT_MS = 5000;

type Profile = { appDid: string; name?: string | null; links?: { id: string; url: string }[] | null };

const isHttpUrl = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
};

/** The company's Labs as `renownUrl` announces it; see {@link LabsLookup}. */
export async function findLabs(renownUrl: string | undefined, deps: FindLabsDeps = {}): Promise<LabsLookup> {
  if (!renownUrl) return { kind: "none", reason: "no-renown" };
  let renown: string;
  try {
    renown = canonicalRenownUrl(renownUrl);
  } catch (error) {
    return { kind: "unreachable", renownUrl, error: (error as Error).message };
  }
  if (isPublicRenown(renown)) return { kind: "none", reason: "public-renown", renownUrl: renown };
  const budgetMs = deps.budgetMs ?? 15_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outOfTime = new Promise<LabsLookup>((resolve) => {
    timer = setTimeout(
      () => resolve({ kind: "unreachable", renownUrl: renown, error: `no answer within ${budgetMs / 1000} s` }),
      budgetMs,
    );
  });
  try {
    return await Promise.race([lookup(renown, deps), outOfTime]);
  } finally {
    clearTimeout(timer);
  }
}

async function lookup(renown: string, deps: FindLabsDeps): Promise<LabsLookup> {
  const fetchFn = deps.fetch ?? fetch;
  const discover = deps.discover ?? discoverSwitchboard;
  const { endpoint } = await discover({ baseUrl: renown, timeoutMs: 3000 });
  if (!endpoint) return { kind: "unreachable", renownUrl: renown, error: "its switchboard is not known" };
  let profiles: Profile[];
  let truncated = false;
  try {
    ({ profiles, truncated } = await readProfiles(`${new URL(endpoint).origin}/graphql/renown-stats`, fetchFn));
  } catch (error) {
    return { kind: "unreachable", renownUrl: renown, error: (error as Error).message };
  }
  const accepted = new Map<string, LabsCandidate>();
  const refused: LabsRefusal[] = [];
  for (const profile of profiles) {
    for (const link of profile.links ?? []) {
      if (link.id !== DISCOVERY_LINK) continue;
      const verdict = await readDiscovery(link.url, renown, fetchFn);
      if ("why" in verdict) {
        refused.push({ appDid: profile.appDid, url: link.url, why: verdict.why });
        continue;
      }
      const key = canonicalLabs(verdict.labs);
      if (!accepted.has(key)) {
        accepted.set(key, {
          labs: verdict.labs,
          ...(verdict.packageRegistry ? { packageRegistry: verdict.packageRegistry } : {}),
          appDid: profile.appDid,
          ...(profile.name ? { name: profile.name } : {}),
        });
      }
    }
  }
  const more = truncated ? { truncated: true as const } : {};
  const candidates = [...accepted.values()];
  if (candidates.length === 1) return { kind: "found", renownUrl: renown, ...candidates[0], ...more };
  if (candidates.length > 1) return { kind: "several", renownUrl: renown, candidates, ...more };
  return { kind: "none", reason: "no-labs", renownUrl: renown, ...(refused.length ? { refused } : {}), ...more };
}

/** Every app profile, page by page; `truncated` when the last page read still had a next. */
async function readProfiles(
  statsUrl: string,
  fetchFn: typeof fetch,
): Promise<{ profiles: Profile[]; truncated: boolean }> {
  const query = `query ($limit: Int, $after: String) {
    appProfiles(limit: $limit, after: $after) { items { appDid name links { id url } } next }
  }`;
  const profiles: Profile[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetchFn(statsUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, variables: { limit: PAGE_SIZE, ...(after ? { after } : {}) } }),
    });
    if (!res.ok) throw new Error(`renown-stats answered ${res.status}`);
    const body = (await res.json()) as {
      data?: { appProfiles?: { items?: Profile[]; next?: string | null } };
      errors?: { message: string }[];
    };
    if (body.errors?.length) throw new Error(body.errors[0].message);
    const result = body.data?.appProfiles;
    profiles.push(...(result?.items ?? []));
    after = result?.next ?? null;
    if (!after) return { profiles, truncated: false };
  }
  return { profiles, truncated: true };
}

type Discovery = { labs: string; packageRegistry?: string };

/** The discovery file at `url`, accepted when it names `renown` back. */
async function readDiscovery(
  url: string,
  renown: string,
  fetchFn: typeof fetch,
): Promise<Discovery | { why: LabsRefusal["why"] }> {
  let body: unknown;
  try {
    const res = await fetchFn(url, {
      credentials: "omit",
      signal: AbortSignal.timeout(LINK_TIMEOUT_MS),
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
  return {
    labs: doc.labs,
    ...(isHttpUrl(doc.packageRegistry) ? { packageRegistry: doc.packageRegistry } : {}),
  };
}

const canonicalLabs = (url: string) => {
  const parsed = new URL(url);
  return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/, "")}`;
};
