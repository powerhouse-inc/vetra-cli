/**
 * Fakes of the three services Studio connects the drive through, answering
 * GraphQL over an injected `fetch`: the company Renown's workload API, a
 * Vetra Labs, and the Studio switchboard. Each records the calls it was
 * asked, with the bearer each carried.
 */
import { verifyAuthBearerToken } from "@renown/sdk/node";

export type Call = { url: string; op: string; variables: Record<string, unknown>; bearer?: string };

type Handler = (variables: Record<string, unknown>, call: Call) => unknown;

/** A GraphQL answer the fake gives: data, or a refusal with a code. */
export class Refusal extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** `fetch` that routes `POST <url>` by the operation's name to `routes[url][op]`. */
export function fakeFetch(
  routes: Record<string, Partial<Record<string, Handler>> | undefined>,
  calls: Call[],
): typeof fetch {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
    const op = /^\s*(?:query|mutation)\s+([A-Za-z_]\w*)/.exec(body.query)?.[1] ?? "?";
    const auth = new Headers(init?.headers).get("authorization");
    const call: Call = { url, op, variables: body.variables ?? {}, ...(auth ? { bearer: auth.replace(/^Bearer /, "") } : {}) };
    calls.push(call);
    const handler = routes[url]?.[op];
    if (!handler) return Response.json({ errors: [{ message: `no ${op} at ${url}` }] }, { status: 400 });
    try {
      return Response.json({ data: await handler(call.variables, call) });
    } catch (error) {
      if (error instanceof Refusal) {
        return Response.json({ errors: [{ message: error.message, extensions: { code: error.code } }] });
      }
      throw error;
    }
  };
}

/** A bearer the fake login mints: names the host it is for. */
export const bearerFor = (aud: string) => Promise.resolve(`bearer-for:${aud}`);

export const RENOWN = "https://renown.acme.example";
export const RENOWN_API = "https://renown-api.acme.example/graphql/renown-workload";
export const discover = () => Promise.resolve({ endpoint: "https://renown-api.acme.example/graphql", answered: true });

type RenownApp = { appDid: string; ownerAddress: string; keys: { repository: string; disabled: boolean }[] };

/** The company Renown's owner fields: apps by DID, challenges, proofs checked as Renown checks them. */
export function fakeRenown(o: { caller: string; owner?: Record<string, string> }) {
  const apps = new Map<string, RenownApp>();
  const owners = new Map<string, string>(Object.entries(o.owner ?? {}));
  const challenges = new Set<string>();
  const attached: Record<string, unknown>[] = [];
  let n = 0;
  async function prove(proof: string, appDid: string, prefix: string) {
    const aud = (JSON.parse(Buffer.from(proof.split(".")[1], "base64url").toString()) as { aud?: string }).aud ?? "";
    if (!aud.startsWith(prefix) || !challenges.delete(aud)) throw new Refusal("The challenge is unknown", "INVALID_PROOF");
    const verified = await verifyAuthBearerToken(proof, { audience: aud });
    if (!verified || verified.issuer !== appDid) throw new Refusal("proof is not signed by appDid", "INVALID_PROOF");
    const address = verified.verifiableCredential.credentialSubject.address;
    if (String(address).toLowerCase() !== o.caller.toLowerCase()) throw new Refusal("proof names another address", "INVALID_PROOF");
  }
  const routes = {
    App: ({ appDid }: Record<string, unknown>) => {
      const app = apps.get(String(appDid));
      return { app: app && app.ownerAddress === o.caller ? app : null };
    },
    AppRegistrationChallenge: () => {
      const challenge = `urn:renown:app-registration:${++n}`;
      challenges.add(challenge);
      return { appRegistrationChallenge: { challenge, expiresAt: "x" } };
    },
    RegisterApp: async ({ appDid, proof }: Record<string, unknown>) => {
      await prove(String(proof), String(appDid), "urn:renown:app-registration:");
      if (owners.has(String(appDid)) || apps.has(String(appDid))) {
        throw new Refusal(`The app ${String(appDid)} is registered already`, "APP_EXISTS");
      }
      const app = { appDid: String(appDid), ownerAddress: o.caller, keys: [] };
      apps.set(app.appDid, app);
      return { registerApp: app };
    },
    AppActionChallenge: ({ action }: Record<string, unknown>) => {
      const challenge = `urn:renown:app-action:${String(action)}:${++n}`;
      challenges.add(challenge);
      return { appActionChallenge: { challenge, expiresAt: "x" } };
    },
    AttachRepository: async (v: Record<string, unknown>) => {
      await prove(String(v.appProof), String(v.appDid), "urn:renown:app-action:attachRepository:");
      attached.push(v);
      apps.get(String(v.appDid))?.keys.push({ repository: String(v.repository), disabled: false });
      return { attachRepository: { did: "did:key:workload", repository: v.repository } };
    },
  };
  return { apps, attached, routes };
}
