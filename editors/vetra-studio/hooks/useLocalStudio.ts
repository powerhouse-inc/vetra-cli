/**
 * Whether this Studio runs on the developer's machine: no vetra.io
 * environment id in `studio.config.json`. `null` until the file is read.
 * Settings and the package editor's GitHub section read the same rule.
 */
import { useEffect, useState } from "react";
import { resolveStudioEnvironmentId } from "./preview-server-client.js";

export function useLocalStudio(): boolean | null {
  const [local, setLocal] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    resolveStudioEnvironmentId()
      .then((id) => alive && setLocal(id === null))
      .catch(() => alive && setLocal(false));
    return () => {
      alive = false;
    };
  }, []);
  return local;
}
