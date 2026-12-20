import type { DefinitionSource } from "@powerhousedao/shared/clis/definition-sources";
import * as tooling from "document-model/tooling";
import type { NormalizedDocumentModelResult } from "document-model/tooling";

type AdaptSource = (value: unknown, source: DefinitionSource) => NormalizedDocumentModelResult;
type DeclarationFiles = (root: string, directory: string) => readonly `./${string}`[];

// The pinned next.18 release uses the old names. Local next/6.4 builds
// expose the same two functions without the code-first prefix.
function modelTools(api:
  | { adaptDocumentModelSource: AdaptSource; modelDeclarationFiles: DeclarationFiles }
  | { adaptCodeFirstDocumentModelSource: AdaptSource; codeFirstDeclarationFiles: DeclarationFiles },
) {
  if ("adaptDocumentModelSource" in api) return api;
  return {
    adaptDocumentModelSource: api.adaptCodeFirstDocumentModelSource,
    modelDeclarationFiles: api.codeFirstDeclarationFiles,
  };
}

export const { adaptDocumentModelSource, modelDeclarationFiles } = modelTools(tooling);
