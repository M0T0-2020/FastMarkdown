import React, { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { FileText, Plus } from "lucide-react";
import type { ThemeMode } from "../types";

interface GhostPayload {
  title: string;
  theme?: ThemeMode;
  target?: string | null;
  targetTitle?: string | null;
}

export const TabDragGhost: React.FC = () => {
  const [payload, setPayload] = useState<GhostPayload>({
    title: "ドキュメント",
    theme: "dark",
    target: null,
    targetTitle: null,
  });

  useEffect(() => {
    document.documentElement.classList.add("drag-ghost-window");
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen<GhostPayload>("drag-ghost-update", ({ payload: next }) => {
      if (next) setPayload(next);
    }).then((unlisten) => {
      if (disposed) unlisten();
      else stop = unlisten;
    });
    return () => {
      disposed = true;
      stop?.();
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("light", payload.theme === "light");
    document.documentElement.classList.toggle("sepia", payload.theme === "sepia");
  }, [payload.theme]);

  const isMerge = Boolean(payload.target);

  return (
    <div className={`ghost-drag-card ${isMerge ? "merge-ready" : ""}`}>
      <strong className="drag-file-name">
        {isMerge ? <Plus size={14} aria-hidden="true" /> : <FileText size={14} aria-hidden="true" />}
        <span>{payload.title}</span>
      </strong>
      <div className="ghost-drag-meta">
        <span>
          {isMerge
            ? `離すと「${payload.targetTitle || "他のウィンドウ"}」に結合`
            : "離すと新しいウィンドウに切り離す"}
        </span>
        <kbd>Esc</kbd>
      </div>
    </div>
  );
};
