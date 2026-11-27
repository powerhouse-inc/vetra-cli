import { fetchWithBearer } from "@powerhousedao/reactor-browser";
import type { EnvironmentSummary, ListScope, TokenProvider } from "./types.js";

type GqlResponse<T> = { data?: T; errors?: Array<{ message?: string }> };

/** POSTs `query` to `endpoint`, bearing `bearer`'s token for it (F3g): once
 * more without `aud` when a switchboard older than 6.4 refuses the named one. */
async function gql<T>(
  endpoint: string,
  query: string,
  variables: Record<string, unknown>,
  bearer?: TokenProvider | null,
): Promise<T> {
  const send = (token?: string) =>
    fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ query, variables }),
    });
  const res = bearer
    ? (
        await fetchWithBearer(
          endpoint,
          async (target) => (await bearer(target)) ?? undefined,
          send,
        )
      ).response
    : await send();
  if (!res.ok) {
    throw new Error(`GraphQL request failed: ${res.status} ${res.statusText}`);
  }
  const json = (await res.json()) as GqlResponse<T>;
  if (json.errors?.length) {
    throw new Error(json.errors[0].message ?? "GraphQL error");
  }
  return json.data as T;
}

/** List the caller's environments. The `scope` is enforced server-side. */
export async function fetchMyEnvironments(
  endpoint: string,
  scope: ListScope,
  bearer?: TokenProvider | null,
): Promise<EnvironmentSummary[]> {
  const data = await gql<{ myEnvironments: EnvironmentSummary[] }>(
    endpoint,
    `query ($scope: ListScope!) {
      myEnvironments(scope: $scope) {
        id name subdomain customDomain status owner createdBy
      }
    }`,
    { scope },
    bearer,
  );
  return data.myEnvironments;
}

/**
 * Keep only the caller's own environments: owned by me, or unclaimed (owner
 * null) but created by me. The MINE scope is enforced server-side but still
 * returns unclaimed envs, so this trims the leak.
 */
export function filterOwn(
  items: EnvironmentSummary[],
  viewer: string | undefined,
): EnvironmentSummary[] {
  const me = viewer?.toLowerCase() ?? null;
  if (me === null) return [];
  return items.filter((e) => {
    const owner = e.owner?.toLowerCase() ?? null;
    const createdBy = e.createdBy?.toLowerCase() ?? null;
    return owner === me || (owner === null && createdBy === me);
  });
}
