import {
  fetchMyEnvironments as fetchEnvironments,
  type EnvironmentSummary,
  type ListScope,
  type TokenProvider,
} from "../../../cloud-client/index.js";
import { resolveCloudGraphqlEndpoint } from "./cloudClient.js";

export type { EnvironmentSummary, ListScope };

/** List the caller's own environments against the cloud switchboard, with
 * `bearer`'s token for its host. `scope` is enforced server-side. */
export async function fetchMyEnvironments(
  scope: ListScope,
  bearer?: TokenProvider | null,
): Promise<EnvironmentSummary[]> {
  return fetchEnvironments(await resolveCloudGraphqlEndpoint(), scope, bearer);
}
