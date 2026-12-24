import { useEffect, useState } from "react";
import { api, type PathResponse } from "./api.ts";

/** The ways from one topic to another, once they're worked out. */
export function usePath(pair: [string, string] | undefined, reloadKey: string): PathResponse | null {
  const [path, setPath] = useState<PathResponse | null>(null);
  const [a, b] = pair ?? [];
  useEffect(() => {
    if (!a || !b) { setPath(null); return; }
    let live = true;
    api.explore.path(a, b).then((p) => live && setPath(p), () => live && setPath({ from: a, to: b, paths: [], hidden_private: 0 }));
    return () => { live = false; };
  }, [a, b, reloadKey]);
  return path;
}
