/**
 * One GitHub connection for the Studio tab: Settings → GitHub and the package
 * editor's GitHub section read the same state, so connecting in one shows in
 * the other at once. A view outside the provider keeps its own (tests, a
 * panel rendered alone).
 */
import { createContext, useContext, type ReactNode } from "react";
import { useLocalGithub, type LocalGithubView } from "./useLocalGithub.js";

const GithubConnectionContext = createContext<LocalGithubView | undefined>(
  undefined,
);

export function GithubConnectionProvider({
  children,
}: {
  children: ReactNode;
}) {
  const view = useLocalGithub();
  return (
    <GithubConnectionContext.Provider value={view}>
      {children}
    </GithubConnectionContext.Provider>
  );
}

/** The tab's connection, or this view's own when no provider is above it. */
export function useGithubConnection(): LocalGithubView {
  const shared = useContext(GithubConnectionContext);
  const own = useLocalGithub({ enabled: shared === undefined });
  return shared ?? own;
}
