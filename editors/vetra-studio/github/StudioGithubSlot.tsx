/**
 * What the Powerhouse package editor shows in its GitHub section inside
 * Studio (`@powerhousedao/vetra/editors/vetra-package`'s slot): the local
 * GitHub panel in a Studio on the developer's machine, and the hosted status
 * line once a Studio hosted on vetra.io has launched. Settings shows the same
 * state: both read the tab's one GitHub connection.
 */
import {
  PackageGithubSlotProvider,
  type PackageGithubSlot,
} from "@powerhousedao/vetra/editors/vetra-package";
import type { StudioProductState } from "document-models/studio-product";
import { createContext, useContext, type ReactNode } from "react";
import { useLocalStudio } from "../hooks/useLocalStudio.js";
import type { StartProductDrive } from "../idea/startProduct.js";
import { GithubConnectionProvider } from "./GithubConnection.js";
import { GithubStatusLine } from "./GithubStatusLine.js";
import { LocalGithubPanel } from "./LocalGithubPanel.js";

/** The shell's product, for the hosted status line. */
export interface StudioGithubProduct {
  product: StudioProductState | null;
  productId: string | null;
  drive?: StartProductDrive;
}

export const StudioGithubContext = createContext<
  StudioGithubProduct | undefined
>(undefined);

export const StudioGithubSlot: PackageGithubSlot = () => {
  const local = useLocalStudio();
  const hosted = useContext(StudioGithubContext);
  if (local === null)
    return <p className="text-sm text-muted-foreground">Checking GitHub…</p>;
  if (local) return <LocalGithubPanel />;
  if (hosted?.product?.liveVersion != null) {
    return (
      <GithubStatusLine
        product={hosted.product}
        productId={hosted.productId}
        drive={hosted.drive}
      />
    );
  }
  return (
    <p className="text-sm text-muted-foreground">
      GitHub becomes available after your first launch.
    </p>
  );
};

/** Everything the shell puts around the document editor and Settings for GitHub. */
export function StudioGithubProviders({
  children,
  ...product
}: StudioGithubProduct & { children: ReactNode }) {
  return (
    <GithubConnectionProvider>
      <StudioGithubContext.Provider value={product}>
        <PackageGithubSlotProvider slot={StudioGithubSlot}>
          {children}
        </PackageGithubSlotProvider>
      </StudioGithubContext.Provider>
    </GithubConnectionProvider>
  );
}
