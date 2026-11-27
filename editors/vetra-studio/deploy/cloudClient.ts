import type { BearerTarget } from "@powerhousedao/reactor-browser";
import {
  createReactorClient,
  type ReactorGraphQLClient,
  type TokenProvider,
} from "../../../cloud-client/index.js";
import { resolveStudioCloudSwitchboardUrl } from "../hooks/preview-server-client.js";

let endpointPromise: Promise<string> | undefined;

/** Thrown when this studio has no cloud switchboard in studio.config.json. */
export const CLOUD_NOT_CONFIGURED =
  "This studio has no Vetra Cloud switchboard configured, so it can't deploy. Restart the studio, or contact support if it persists.";

/**
 * GraphQL endpoint of the cloud switchboard the agent was pointed at
 * (studio.config.json). No default: guessing staging sent prod studios'
 * credentials to staging (401).
 */
export function resolveCloudGraphqlEndpoint(): Promise<string> {
  endpointPromise ??= resolveStudioCloudSwitchboardUrl()
    .catch(() => null)
    .then((url) => {
      if (!url) throw new Error(CLOUD_NOT_CONFIGURED);
      return `${url.replace(/\/$/, "")}/graphql`;
    });
  // A missing config is retried on the next call (studio.config.json may land later).
  endpointPromise.catch(() => {
    endpointPromise = undefined;
  });
  return endpointPromise;
}

type RenownTokenSource = {
  user?: unknown;
  getBearerToken: (opts: {
    expiresIn: number;
    aud?: string | false;
  }) => Promise<string | null>;
};

/**
 * Mint a Renown bearer for a cloud request to `target`. It names the host
 * the request goes to (`target.aud`, F3g); `aud: false` names none, for the
 * one retry at a switchboard older than 6.4, which refuses any `aud` (the
 * cloud clients send that retry: `cloud-client`'s `createReactorClient` and
 * `fetchMyEnvironments`, and `gql` in `githubConnect.ts`). Null when signed
 * out, and for a request with no target (it would name no host).
 */
export async function getAuthToken(
  renown: unknown,
  target: BearerTarget | undefined,
): Promise<string | null> {
  const source = renown as RenownTokenSource | null | undefined;
  if (!target || !source || typeof source.getBearerToken !== "function")
    return null;
  try {
    return await source.getBearerToken({ expiresIn: 600, aud: target.aud });
  } catch {
    return null;
  }
}

/** The cloud bearers of `renown`'s login, minted per request. */
export function cloudBearer(renown: unknown): TokenProvider {
  return (target) => getAuthToken(renown, target);
}

/** Whether `renown` holds a login that can mint cloud bearers. */
export function signedIn(renown: unknown): boolean {
  const source = renown as RenownTokenSource | null | undefined;
  return !!source?.user && typeof source.getBearerToken === "function";
}

export type AuthTokenProvider = TokenProvider;

let authTokenProvider: AuthTokenProvider | null = null;

/** Register the bearer-token provider used for every reactor client request. */
export function setAuthTokenProvider(provider: AuthTokenProvider | null): void {
  authTokenProvider = provider;
}

async function resolveToken(
  target?: BearerTarget,
): Promise<string | null | undefined> {
  if (authTokenProvider) {
    try {
      return await authTokenProvider(target);
    } catch {
      /* fall through to the global Renown instance */
    }
  }
  if (typeof window !== "undefined") {
    const renown = (
      window as unknown as { ph?: { renown?: RenownTokenSource } }
    ).ph?.renown;
    if (renown) return getAuthToken(renown, target);
  }
  return null;
}

let clientPromise: Promise<ReactorGraphQLClient> | undefined;

function resolveClient(): Promise<ReactorGraphQLClient> {
  clientPromise ??= resolveCloudGraphqlEndpoint().then((endpoint) =>
    createReactorClient(endpoint, resolveToken),
  );
  clientPromise.catch(() => {
    clientPromise = undefined;
  });
  return clientPromise;
}

/**
 * Reactor GraphQL client for signed action push/pull against the cloud. The
 * endpoint is only known once studio.config.json loads, so every method
 * forwards to the client built for it.
 */
export const client: ReactorGraphQLClient = new Proxy(
  // Shape only (which methods exist); never sends a request.
  createReactorClient("https://unconfigured.invalid/graphql", resolveToken),
  {
    get(shape, prop, receiver) {
      const value: unknown = Reflect.get(shape, prop, receiver);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        const real = await resolveClient();
        const method = Reflect.get(real, prop) as (...a: unknown[]) => unknown;
        return method.apply(real, args);
      };
    },
  },
);
