/**
 * The repository's address in the project's package document (`githubUrl`):
 * the document the Specs explorer shows as the package row. The explorer
 * picks the first `powerhouse/package` document by name, then id; so does
 * this. Best effort: a Studio without a package document records nothing.
 */
import { findInDrive, type DriveFindClient, type EmbeddedDrive } from "../helpers/embedded-drive.js";

const PACKAGE_DOCUMENT_TYPE = "powerhouse/package";

type PackageClient = DriveFindClient & {
  execute(id: string, branch: string, actions: unknown[]): Promise<unknown>;
};

export async function recordPackageGithubUrl(
  getDrive: () => Promise<EmbeddedDrive | undefined>,
  url: string,
): Promise<"recorded" | "no-package-document"> {
  const drive = await getDrive();
  if (!drive) return "no-package-document";
  const client = drive.reactor.client as unknown as PackageClient;
  const docs = await findInDrive(client, drive.driveId, PACKAGE_DOCUMENT_TYPE);
  const first = [...docs]
    .sort((a, b) => (a.header.name ?? "").localeCompare(b.header.name ?? "") || a.header.id.localeCompare(b.header.id))
    .at(0);
  if (!first) return "no-package-document";
  // Loaded here: the model's entry also exports React hooks.
  const { setPackageGithubUrl } = await import("@powerhousedao/vetra/document-models/vetra-package");
  await client.execute(first.header.id, "main", [setPackageGithubUrl({ url })]);
  return "recorded";
}
