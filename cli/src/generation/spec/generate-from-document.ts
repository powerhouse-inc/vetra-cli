/**
 * Document-driven codegen wrappers. Each function takes a `PHDocument` of the
 * matching Vetra type and translates its state into generator arguments.
 *
 * Callers are responsible for `await project.save()` after one or more
 * `generate*FromDocument` calls — leaving it out here lets a CLI batch
 * multiple specs into a single save.
 */
import {
  generateApp,
  generateEditor,
  generateProcessor,
  generateSubgraph,
  type GenerateSubgraphOptions,
} from "../index.js";
import {
  PROCESSOR_APPS,
  type ProcessorApp,
  type ProcessorApps,
} from "@powerhousedao/shared/processors";
import { kebabCase } from "change-case";
import type { Project } from "ts-morph";

import type {
  AppModuleDocument,
  DocumentEditorDocument,
  ProcessorModuleDocument,
  SubgraphModuleDocument,
} from "./specs.js";

export async function generateEditorFromDocument(
  doc: DocumentEditorDocument,
  project: Project,
): Promise<void> {
  const state = doc.state.global;
  const documentTypes = state.documentTypes.map((dt) => dt.documentType);
  await generateEditor(
    {
      editorName: state.name,
      documentTypes,
      editorId: kebabCase(state.name),
    },
    project,
  );
}

export async function generateProcessorFromDocument(
  doc: ProcessorModuleDocument,
  project: Project,
): Promise<void> {
  const state = doc.state.global;
  // The document model stores `relational`,
  // codegen expects `relationalDb`.
  let processorType: "analytics" | "relationalDb";
  if (state.type === "analytics") {
    processorType = "analytics";
  } else if (state.type === "relational") {
    processorType = "relationalDb";
  } else {
    throw new Error(`Unsupported processor type: "${state.type}"`);
  }

  const documentTypes = state.documentTypes.map((dt) => dt.documentType);
  const processorApps = state.processorApps;
  if (!isProcessorApps(processorApps)) {
    throw new Error(`Unsupported processor apps: ${processorApps.join(", ")}`);
  }
  await generateProcessor(
    {
      processorName: state.name,
      processorType,
      documentTypes,
      processorApps,
    },
    project,
  );
}

export async function generateSubgraphFromDocument(
  doc: SubgraphModuleDocument,
  project: Project,
  options?: GenerateSubgraphOptions,
): Promise<void> {
  await generateSubgraph(doc.state.global.name, project, options);
}

export async function generateAppFromDocument(
  doc: AppModuleDocument,
  project: Project,
): Promise<void> {
  const state = doc.state.global;
  await generateApp(
    {
      appName: state.name,
      appId: kebabCase(state.name),
      allowedDocumentTypes: state.allowedDocumentTypes ?? [],
      isDragAndDropEnabled: state.isDragAndDropEnabled,
    },
    project,
  );
}

function isProcessorApps(input: readonly string[]): input is ProcessorApps {
  if (input.length === 0) return false;
  if (new Set(input).size !== input.length) return false;
  if (!input.every((i) => PROCESSOR_APPS.includes(i as ProcessorApp))) {
    return false;
  }
  return true;
}
