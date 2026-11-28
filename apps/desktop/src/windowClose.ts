import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, isTauriRuntime } from "./api";

// Install the response listener before asking children, so fast replies cannot be lost.
export async function collectChildDrafts(requesterLabel?: string): Promise<{dirty: number; labels: string[]}> {
  const children = (await api.listNoteWindows()).filter(w => w.label.startsWith("note-"));
  const labels = children.map(w => w.label);
  if (!children.length) return { dirty: 0, labels };
  const senderLabel = requesterLabel ?? (isTauriRuntime() ? getCurrentWindow().label : "main");
  const requestId = crypto.randomUUID();
  const pending = new Set(labels);
  let count = 0;
  let resolve!: (count: number) => void;
  let reject!: (reason: Error) => void;
  const response = new Promise<number>((yes, no) => { resolve = yes; reject = no; });
  const stop = await listen<{requestId: string; label: string; dirty: number}>("close-draft-response", ({payload}) => {
    if (payload.requestId !== requestId || !pending.delete(payload.label)) return;
    count += payload.dirty;
    if (!pending.size) resolve(count);
  });
  const timeout = setTimeout(() => reject(new Error("子ウィンドウの状態を確認できませんでした。もう一度閉じてください。")), 5000);
  try {
    const [count] = await Promise.all([response, Promise.all(children.map(w => emitTo(w.label, "close-draft-request", {requestId, requesterLabel: senderLabel})))]);
    return { dirty: count, labels };
  } finally {
    clearTimeout(timeout);
    stop();
  }
}
