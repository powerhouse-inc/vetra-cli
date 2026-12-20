import type { DocumentModelModule } from "@powerhousedao/shared/document-model";
import {
  AgentV1,
  AppModuleV1,
  DocumentEditorV1,
  ProcessorModuleV1,
  SubgraphModuleV1,
} from "@powerhousedao/vetra/document-models";
import { documentModelDocumentModelModule } from "document-model";

export type AppModuleDocument = ReturnType<typeof AppModuleV1.utils.createDocument>;
export type DocumentEditorDocument = ReturnType<typeof DocumentEditorV1.utils.createDocument>;
export type ProcessorModuleDocument = ReturnType<typeof ProcessorModuleV1.utils.createDocument>;
export type SubgraphModuleDocument = ReturnType<typeof SubgraphModuleV1.utils.createDocument>;

// The command selects a model by document type at runtime. Keep its reducer,
// creators and document factory together when erasing the model-specific state.
function specEntryFromModule(model: DocumentModelModule<any>) {
  return {
    documentType: model.documentModel.global.id,
    reducer: model.reducer,
    utils: model.utils,
    actions: model.actions,
    createDocument: model.utils.createDocument,
    jsonSpec: model.documentModel.global,
  };
}

const specs = new Map(
  [
    documentModelDocumentModelModule,
    DocumentEditorV1,
    ProcessorModuleV1,
    SubgraphModuleV1,
    AppModuleV1,
    // Agents can be authored as specs but have no generator yet.
    AgentV1,
  ].map((model) => {
    const entry = specEntryFromModule(model);
    return [entry.documentType, entry] as const;
  }),
);

export function getSpecEntry(documentType: string) {
  const entry = specs.get(documentType);
  if (!entry) {
    throw new Error(`No spec handler registered for "${documentType}"`);
  }
  return entry;
}

export function listSpecDocumentTypes(): string[] {
  return [...specs.keys()];
}
