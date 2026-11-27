/**
 * The agent's bearers for Vetra Cloud (F3g). Each names the host its request
 * goes to (`aud`, the URL's authority) and goes through reactor-browser's
 * clients (`makeAuthMiddleware` in `cloud-client`, `fetchWithBearer`), which
 * send the request once more with a bearer that names none when a switchboard
 * older than 6.4 refuses it (one that verifies without an audience refuses
 * any `aud`). The cloud runs such switchboards until it moves to 6.4.
 */
import type {
  BearerTarget,
  BearerTokenProvider,
} from "@powerhousedao/reactor-browser/graphql-client";
import type { TokenProvider } from "../../../cloud-client/index.js";
import { getBearerToken } from "../auth/renown.js";

/** The agent's cloud bearer for a request to `target`; null while no wallet
 * approved the agent, and for a request with no target (it names no host). */
export function cloudBearer(workdir: string, renownUrl: string): TokenProvider {
  return (target?: BearerTarget) =>
    target ? getBearerToken(workdir, renownUrl, { aud: target.aud }) : Promise.resolve(null);
}

/** `provider` for a request that needs a bearer: throws `missing()` where it
 * has none, before anything is sent. */
export function requireBearer(
  provider: TokenProvider,
  missing: () => Error,
): BearerTokenProvider {
  return async (target) => {
    const token = await provider(target);
    if (!token) throw missing();
    return token;
  };
}
