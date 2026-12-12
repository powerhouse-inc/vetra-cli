/**
 * The repository's address (`githubUrl`) and the app's DID (`appDid`) in the
 * project's package document: the document the Specs explorer shows as the
 * package row. The explorer picks the first `powerhouse/package` document by
 * name, then id; so does this. Best effort: a Studio without a package
 * document records nothing.
 */
import { findInDrive, type DriveFindClient, type EmbeddedDrive } from "../helpers/embedded-drive.js";

const PACKAGE_DOCUMENT_TYPE = "powerhouse/package";

type PackageClient = DriveFindClient & {
  execute(id: string, branch: string, actions: unknown[]): Promise<unknown>;
};

async function packageDocument(drive: EmbeddedDrive) {
  const client = drive.reactor.client as unknown as PackageClient;
  const docs = await findInDrive(client, drive.driveId, PACKAGE_DOCUMENT_TYPE);
  const first = [...docs]
    .sort((a, b) => (a.header.name ?? "").localeCompare(b.header.name ?? "") || a.header.id.localeCompare(b.header.id))
    .at(0);
  return first ? { client, doc: first } : undefined;
}

export async function recordPackageGithubUrl(
  getDrive: () => Promise<EmbeddedDrive | undefined>,
  url: string,
): Promise<"recorded" | "no-package-document"> {
  const drive = await getDrive();
  const found = drive && (await packageDocument(drive));
  if (!found) return "no-package-document";
  // Loaded here: the model's entry also exports React hooks.
  const { setPackageGithubUrl } = await import("@powerhousedao/vetra/document-models/vetra-package");
  await found.client.execute(found.doc.header.id, "main", [setPackageGithubUrl({ url })]);
  return "recorded";
}

type AppDidAction = (input: { appDid: string }) => unknown;

/** The model's `SET_APP_DID` creator (vetra-package v2); undefined for a model without it. */
async function loadSetAppDid(): Promise<AppDidAction | undefined> {
  const model = (await import("@powerhousedao/vetra/document-models/vetra-package")) as Record<string, unknown>;
  return typeof model.setAppDid === "function" ? (model.setAppDid as AppDidAction) : undefined;
}

/**
 * The app's DID in the package document (`appDid`), set once: a document
 * that names one keeps it. A model without `SET_APP_DID` records nothing.
 */
export async function recordPackageAppDid(
  getDrive: () => Promise<EmbeddedDrive | undefined>,
  appDid: string,
  setAppDid: () => Promise<AppDidAction | undefined> = loadSetAppDid,
): Promise<"recorded" | "already" | "no-package-document" | "model-without-app-did"> {
  const drive = await getDrive();
  const found = drive && (await packageDocument(drive));
  if (!found) return "no-package-document";
  const held = found.doc.state?.global?.appDid;
  if (typeof held === "string" && held !== "") return "already";
  const action = await setAppDid();
  if (!action) return "model-without-app-did";
  await found.client.execute(found.doc.header.id, "main", [action({ appDid })]);
  return "recorded";
}
