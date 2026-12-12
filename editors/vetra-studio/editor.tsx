import {
  useSelectedDrive,
  useSetPHAppConfig,
} from "@powerhousedao/reactor-browser";
import type { ReactNode } from "react";
import { editorConfig } from "./config.js";
import { useLabsDrive } from "./labs/useLabsDrive.js";
import { StudioShell } from "./shell/StudioShell.js";

/** `children` is the open document's editor (Connect's route outlet). */
export default function Editor({ children }: { children?: ReactNode }) {
  useSetPHAppConfig(editorConfig);
  const [document, dispatch] = useSelectedDrive();
  // The company's Vetra Labs and the drive's connection to it, from the Cli.
  const labs = useLabsDrive();
  return (
    <StudioShell
      document={document}
      dispatch={dispatch}
      labsUrl={labs.labsUrl}
      labsDrive={labs}
    >
      {children}
    </StudioShell>
  );
}
