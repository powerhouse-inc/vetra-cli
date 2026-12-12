/**
 * One GraphQL call to a Renown, a Vetra Labs or the Studio switchboard, with
 * the `ph login` bearer that names it. Plain `fetch` (injected in tests); a
 * refusal keeps the service's own words and its code.
 */

/** A service refused or failed a call: its message, its code when it gave one. */
export class GqlCallError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
    readonly status: number | undefined,
  ) {
    super(message);
    this.name = "GqlCallError";
  }
}

export interface GqlCall {
  url: string;
  query: string;
  variables?: Record<string, unknown>;
  bearer?: string;
  fetch?: typeof fetch;
  /** Gives up after this long; 15 s by default. */
  timeoutMs?: number;
}

type Answer<T> = {
  data?: T | null;
  errors?: { message?: string; extensions?: { code?: unknown } }[];
} | null;

/** The call's `data`; throws {@link GqlCallError} on any refusal or failure. */
export async function gqlCall<T>(call: GqlCall): Promise<T> {
  const fetchFn = call.fetch ?? fetch;
  let res: Response;
  try {
    res = await fetchFn(call.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(call.bearer ? { authorization: `Bearer ${call.bearer}` } : {}),
      },
      body: JSON.stringify({ query: call.query, variables: call.variables ?? {} }),
      signal: AbortSignal.timeout(call.timeoutMs ?? 15_000),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new GqlCallError(`${new URL(call.url).origin} cannot be reached: ${reason}`, undefined, undefined);
  }
  const body = (await res.json().catch(() => null)) as Answer<T>;
  const first = body?.errors?.[0];
  if (first) {
    const code = typeof first.extensions?.code === "string" ? first.extensions.code : undefined;
    throw new GqlCallError(first.message ?? `${call.url} refused the call`, code, res.status);
  }
  if (!res.ok || !body?.data) {
    throw new GqlCallError(`${call.url} answered ${res.status}`, undefined, res.status);
  }
  return body.data;
}
