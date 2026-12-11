/**
 * A manual end-to-end check of `findLabs` against a real Renown: the local
 * install setup of vetra-labs (`scripts/local-publish.sh up`, Renown at
 * http://renown.localhost:3000). Not run by CI.
 *
 *   pnpm exec tsx cli/scripts/labs-lookup-e2e.ts
 *
 * It registers a test app in that Renown, as Labs registers itself: a
 * workload identity (Renown's registration token, dev only), then a profile
 * whose `service-discovery` link points to a stub serving a discovery file.
 * It looks Labs up once with a file that names this Renown back, then once
 * with a file that names another. The test app stays in that Renown until
 * `scripts/local-publish.sh down`.
 *
 * Settings: LABS_E2E_RENOWN (http://renown.localhost:3000),
 * LABS_E2E_REGISTRATION_TOKEN (the setup's dev token).
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  buildAndSignCredential,
  createAuthBearerToken,
  DEFAULT_RENOWN_NETWORK_ID,
  MemoryKeyStorage,
  RenownCryptoBuilder,
  SwitchboardClient,
} from "@renown/sdk/node";
import { findLabs } from "../src/labs/find-labs.js";

const RENOWN = process.env.LABS_E2E_RENOWN ?? "http://renown.localhost:3000";
// The test wallet's key is in this file: register only in a Renown on this computer.
const renownHost = new URL(RENOWN).hostname;
if (!["localhost", "127.0.0.1", "[::1]"].includes(renownHost) && !renownHost.endsWith(".localhost")) {
  console.error(
    `Refusing ${RENOWN}: this script registers with a public test key, so it runs only against a Renown on this computer (localhost, *.localhost, 127.0.0.1).`,
  );
  process.exit(1);
}
const TOKEN = process.env.LABS_E2E_REGISTRATION_TOKEN ?? "renown-e2e-dev-only-registration-token";
const REGISTRAR = "x-renown-workload-registration-token";
const CHAIN_ID = 1;
// Renown registers GitHub repositories only, each to one owner: the test
// wallet below owns this public one in the local Renown, so runs repeat.
const REPOSITORY = { id: "681995963", name: "powerhouse-inc/renown" };
// A dev-only test key (LABS_E2E_WALLET_KEY), never a person's wallet.
const WALLET_KEY = (process.env.LABS_E2E_WALLET_KEY ?? `0x${"7a".repeat(32)}`) as `0x${string}`;

// viem is the Renown SDK's dependency, not Studio's: typed here by what this
// script uses.
type Hex = `0x${string}`;
interface TestWallet {
  address: Hex;
  signTypedData: (args: never) => Promise<Hex>;
}
const sdkRequire = createRequire(fileURLToPath(import.meta.resolve("@renown/sdk/node")));
const { privateKeyToAccount } = (await import(sdkRequire.resolve("viem/accounts"))) as {
  privateKeyToAccount: (key: Hex) => TestWallet;
};

async function gql<T>(subgraph: string, query: string, variables: object, headers: Record<string, string> = {}) {
  const res = await fetch(`${RENOWN}/graphql/${subgraph}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ query, variables }),
  });
  const body = (await res.json()) as { data?: T; errors?: { message: string }[] };
  if (body.errors?.length || !body.data) {
    throw new Error(`${subgraph}: ${body.errors?.map((e) => e.message).join("; ") ?? res.status}`);
  }
  return body.data;
}

// The stub Labs: its discovery file names `names` as its Renown.
let names = RENOWN;
const stub = createServer((_req, res) => {
  res.setHeader("content-type", "application/json");
  res.end(
    JSON.stringify({ version: 1, packageRegistry: "http://127.0.0.1:6681", renown: [names], labs: labsUrl }),
  );
});
await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
const port = (stub.address() as AddressInfo).port;
// Labs serves its discovery file at its own address.
const labsUrl = `http://127.0.0.1:${port}`;
const link = `${labsUrl}/.well-known/powerhouse.json`;

try {
  const wallet = privateKeyToAccount(WALLET_KEY);
  const { registerWorkloadIdentity } = await gql<{ registerWorkloadIdentity: { did: string } }>(
    "renown-workload",
    `mutation ($input: RegisterWorkloadIdentityInput!) { registerWorkloadIdentity(input: $input) { did } }`,
    {
      input: {
        repositoryId: REPOSITORY.id,
        repository: REPOSITORY.name,
        productionBranch: "main",
        ownerAddress: wallet.address,
        chainId: CHAIN_ID,
      },
    },
    { [REGISTRAR]: TOKEN },
  );
  const appDid = registerWorkloadIdentity.did;

  // The identity's owner writes its first profile through a session the
  // wallet delegates to, relayed with the registration token, as Labs does.
  const session = await new RenownCryptoBuilder()
    .withKeyPairStorage(new MemoryKeyStorage())
    .withChainId(CHAIN_ID)
    .build();
  const credential = await buildAndSignCredential({
    signTypedData: (args) => wallet.signTypedData(args as never),
    address: wallet.address,
    chainId: CHAIN_ID,
    app: "vetra-labs",
    appId: session.did,
  });
  await new SwitchboardClient((query, variables) =>
    gql("renown-auth", query, variables as object),
  ).issueCredential(credential);
  const bearer = await createAuthBearerToken(CHAIN_ID, DEFAULT_RENOWN_NETWORK_ID, wallet.address, session.issuer, {
    expiresIn: 600,
  });
  await gql(
    "renown-stats",
    `mutation ($appDid: String!, $name: String, $website: String, $links: [AppProfileLinkInput!]) {
      upsertAppProfile(appDid: $appDid, name: $name, website: $website, links: $links)
    }`,
    {
      appDid,
      name: "Vetra Labs (e2e)",
      website: labsUrl,
      links: [{ id: "service-discovery", label: "Service discovery", url: link }],
    },
    { authorization: `Bearer ${bearer}`, [REGISTRAR]: TOKEN },
  );
  console.log(`registered ${appDid}, its discovery file at ${link}`);

  const found = await findLabs(RENOWN);
  console.log("names this Renown:", JSON.stringify(found));

  names = "https://renown.other.example";
  const other = await findLabs(RENOWN);
  console.log("names another Renown:", JSON.stringify(other));
} finally {
  stub.close();
}
