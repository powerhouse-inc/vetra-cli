/**
 * The company Renown a project is tied to: `auth.renown.url` of its
 * powerhouse.config.json (written by `ph init --renown`), unless it is one of
 * the public Renowns. On a public Renown anyone with an app writes profile
 * links, so "the company's Labs" means nothing there.
 */
import { projectRenownUrl, sameRenown } from "@powerhousedao/shared/clis/identity";

export const PUBLIC_RENOWNS: readonly string[] = [
  "https://www.renown.id",
  "https://renown-staging.vetra.io",
];

/** Whether `url` names one of the public Renowns. */
export function isPublicRenown(url: string): boolean {
  return PUBLIC_RENOWNS.some((renown) => sameRenown(renown, url));
}

/** The project's Renown when it is a company's; undefined for none or a public one. */
export function companyRenownOf(workdir: string): string | undefined {
  const url = projectRenownUrl(workdir);
  return url && !isPublicRenown(url) ? url : undefined;
}
