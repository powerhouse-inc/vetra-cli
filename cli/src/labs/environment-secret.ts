/**
 * A secret value goes from Studio to Vetra Labs here, and nowhere else: the
 * value is sent only in the GraphQL request body to Labs, with the developer's
 * `ph login` bearer. It is never logged, put in a URL, or put in an error;
 * errors name the environment and the secret only.
 */
import { bearerAudienceOf } from "@renown/sdk/bearer-audience";
import { getLoginBearer, LoginRequiredError } from "../auth/login-session.js";
import { connectGate, type ConnectDriveDeps } from "./connect-drive.js";
import { gqlCall } from "./gql.js";

const SET_SECRET = `mutation SetSecret($name: String!, $key: String!, $value: String!) {
  setSecret(name: $name, key: $key, value: $value) { name }
}`;

export interface SetEnvironmentSecret {
  /** The Labs GraphQL endpoint. */
  labsUrl: string;
  bearer: string;
  /** The environment's name at Labs. */
  environment: string;
  /** The secret's name. */
  secret: string;
  value: string;
  fetch?: typeof fetch;
}

/** A secret Labs did not take: the words name the environment and the secret only. */
export class SecretNotSetError extends Error {
  constructor(environment: string, secret: string, reason: string) {
    super(`The secret "${secret}" of environment "${environment}" was not set: ${reason}`);
    this.name = "SecretNotSetError";
  }
}

/** The gate refused: the words are the connection's own and hold no value. */
export class SecretGateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretGateError";
  }
}

/** The words of `error` when they are known to hold no value; otherwise a fixed line. */
export function secretFailureWords(error: unknown): string {
  if (error instanceof SecretNotSetError || error instanceof SecretGateError || error instanceof LoginRequiredError) {
    return error.message;
  }
  return "The secret was not set.";
}

/** Sets one secret of an environment at Labs (`setSecret`); throws {@link SecretNotSetError}. */
export async function setEnvironmentSecret(input: SetEnvironmentSecret): Promise<void> {
  try {
    await gqlCall({
      url: input.labsUrl,
      query: SET_SECRET,
      variables: { name: input.environment, key: input.secret, value: input.value },
      bearer: input.bearer,
      fetch: input.fetch,
    });
  } catch (error) {
    // Labs' own words are left out: nothing but the names may reach a message.
    const reached = (error as { status?: unknown }).status !== undefined;
    throw new SecretNotSetError(
      input.environment,
      input.secret,
      reached ? "Vetra Labs refused it." : "Vetra Labs cannot be reached.",
    );
  }
}

/**
 * Sets a secret as the `ph login` of this project at the company's Labs. The
 * gate is the connection's: a local Studio, a company Renown, a Labs it
 * announces, a login that signs. Throws when the gate does not pass.
 */
export async function setSecretAsLogin(
  workdir: string,
  input: { environment: string; secret: string; value: string },
  deps: Pick<ConnectDriveDeps, "labs" | "env" | "cloud" | "bearer" | "fetch"> = {},
): Promise<void> {
  const gate = await connectGate(workdir, deps);
  if (!gate.ready) {
    const state = gate.state;
    throw new SecretGateError(
      "message" in state ? state.message : "This Studio is not connected to a Vetra Labs.",
    );
  }
  const labsUrl = new URL("/graphql", gate.labs).toString();
  const aud = bearerAudienceOf(labsUrl) ?? labsUrl;
  const bearer = await (deps.bearer ?? ((a: string) => getLoginBearer(workdir, { aud: a, env: deps.env })))(aud);
  await setEnvironmentSecret({ labsUrl, bearer, ...input, fetch: deps.fetch });
}

