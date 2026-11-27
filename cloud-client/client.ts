import {
  createClient,
  makeAuthMiddleware,
  type ReactorGraphQLClient,
} from "@powerhousedao/reactor-browser";
import type { TokenProvider } from "./types.js";

/** The reactor GraphQL client type, re-exported so consumers can annotate their
 * client/controller adapters with a portable name. */
export type { ReactorGraphQLClient };

/** Reactor GraphQL client that authorizes each request with a fresh bearer
 * token from `tokenProvider`, naming the endpoint's host (F3g); a switchboard
 * older than 6.4 that refuses it gets the request once more with a bearer
 * that names none. Used for signed action push/pull against the cloud
 * switchboard. */
export function createReactorClient(
  endpoint: string,
  tokenProvider: TokenProvider,
): ReactorGraphQLClient {
  return createClient(
    endpoint,
    makeAuthMiddleware(async (target) => (await tokenProvider(target)) ?? undefined, {
      url: endpoint,
    }),
  );
}
