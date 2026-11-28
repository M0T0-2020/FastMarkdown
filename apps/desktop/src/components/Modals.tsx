import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  FolderPlus,
  Trash2,
  Shield,
  Lock,
  Unlock,
  Terminal,
  Download,
  Upload,
  AlertOctagon,
  X,
  Search,
  Sparkles,
  Copy,
  Check,
  AppWindow,
} from "lucide-react";
import { api, pickFolderDialog } from "../api";
import { useAppStore } from "../store";
import type { FileMenuHandlers } from "./FileContextMenu";
import type { VirtualCategoriesExport } from "../types";

const SUPPORTS_CLOSED_BY =
  typeof HTMLDialogElement !== "undefined" &&
  "closedBy" in HTMLDialogElement.prototype;

interface NativeModalProps {
  open: boolean;
  onClose: () => void;
  lightDismiss?: boolean;
  className: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  onKeyDown?: React.KeyboardEventHandler<HTMLDialogElement>;
  children: React.ReactNode;
}

const NativeModal: React.FC<NativeModalProps> = ({
  open,
  onClose,
  lightDismiss = true,
  className,
  ariaLabel,
  ariaLabelledBy,
  onKeyDown,
  children,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pressedOutsideRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          // Already open or detached
        }
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  if (!open) return null;

  const isOutsideDialog = (e: React.PointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    );
  };

  return (
    <dialog
      ref={dialogRef}
      className={`native-modal modal-panel ${className}`}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      {...({ closedby: lightDismiss ? "any" : "closerequest" } as any)}
      onClose={(e) => {
        e.currentTarget.returnValue = "";
        onClose();
      }}
      onPointerDown={(e) => {
        if (!lightDismiss || SUPPORTS_CLOSED_BY) return;
        pressedOutsideRef.current = isOutsideDialog(e);
      }}
      onPointerUp={(e) => {
        if (!lightDismiss || SUPPORTS_CLOSED_BY) return;
        if (pressedOutsideRef.current && isOutsideDialog(e)) {
          dialogRef.current?.close();
        }
        pressedOutsideRef.current = false;
      }}
      onKeyDown={onKeyDown}
    >
      {children}
    </dialog>
  );
};

function highlightMatch(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="quick-open-mark">{text.slice(idx, idx + q.length)}</mark>
      {text.slice(idx + q.length)}
    </>
  );
}

export const QuickOpenModal: React.FC<{ fileMenuHandlers: FileMenuHandlers }> = ({
  fileMenuHandlers,
}) => {
  const quickOpenVisible = useAppStore((s) => s.quickOpenVisible);
  const setQuickOpenVisible = useAppStore((s) => s.setQuickOpenVisible);
  const notes = useAppStore((s) => s.notes);
  const roots = useAppStore((s) => s.roots);
  const selectedRootId = useAppStore((s) => s.selectedRootId);
  const openNoteTab = useAppStore((s) => s.openNoteTab);
  const selectedRoot = useMemo(
    () => roots.find((r) => r.id === selectedRootId) ?? null,
    [roots, selectedRootId]
  );

  const [filter, setFilter] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (quickOpenVisible) {
      setFilter("");
      setSelectedIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [quickOpenVisible]);

  const filtered = useMemo(() => {
    if (!quickOpenVisible) return [];
    const q = filter.trim().toLowerCase();
    if (!q) return notes.slice(0, 30);
    return notes
      .filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          n.relative_path.toLowerCase().includes(q) ||
          n.categories.some((c) => c.name.toLowerCase().includes(q))
      )
      .slice(0, 30);
  }, [quickOpenVisible, notes, filter]);

  useEffect(() => {
    if (!quickOpenVisible || !listRef.current) return;
    const item = listRef.current.children[selectedIndex] as HTMLElement | undefined;
    item?.scrollIntoView({ block: "nearest" });
  }, [quickOpenVisible, selectedIndex, filtered.length]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDialogElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      setQuickOpenVisible(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) {
        setSelectedIndex((i) => (i + 1) % filtered.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) {
        setSelectedIndex((i) => (i - 1 + filtered.length) % filtered.length);
      }
    } else if (e.key === "Home" && document.activeElement !== inputRef.current) {
      e.preventDefault();
      setSelectedIndex(0);
    } else if (e.key === "End" && document.activeElement !== inputRef.current) {
      e.preventDefault();
      setSelectedIndex(Math.max(0, filtered.length - 1));
    } else if (e.key === "Enter" && filtered[selectedIndex]) {
      e.preventDefault();
      void openNoteTab(filtered[selectedIndex].id);
      setQuickOpenVisible(false);
    }
  };

  return (
    <NativeModal
      open={quickOpenVisible}
      onClose={() => setQuickOpenVisible(false)}
      className="quick-open-panel"
      ariaLabel="クイックオープン"
      onKeyDown={handleKeyDown}
    >
      <div className="quick-open-header">
        <Search size={16} aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          autoFocus
          aria-label="ノートを検索して開く"
          placeholder={
            selectedRoot
              ? `${selectedRoot.display_name} 内のノート・パス・タグで検索 (Cmd/Ctrl+P)...`
              : "フォルダを選択してからノートを検索..."
          }
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setSelectedIndex(0);
          }}
        />
        <button
          type="button"
          className="icon-btn"
          aria-label="閉じる"
          title="閉じる (Esc)"
          onClick={() => setQuickOpenVisible(false)}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="quick-open-list" ref={listRef}>
        {filtered.length === 0 ? (
          <div className="empty-hint">一致するノートがありません</div>
        ) : (
          filtered.map((n, idx) => (
            <div
              key={n.id}
              role="button"
              tabIndex={0}
              onFocus={() => setSelectedIndex(idx)}
              onMouseEnter={() => setSelectedIndex(idx)}
              onContextMenu={fileMenuHandlers(n, n.id).onContextMenu}
              onKeyDown={(event) => {
                fileMenuHandlers(n, n.id).onKeyDown(event);
                if (event.key === " ") {
                  event.preventDefault();
                  event.currentTarget.click();
                }
              }}
              className={`quick-open-item ${
                idx === selectedIndex ? "selected" : ""
              }`}
              onClick={() => {
                void openNoteTab(n.id);
                setQuickOpenVisible(false);
              }}
            >
              <div className="quick-open-title" title={n.title}>
                {highlightMatch(n.title, filter)}
              </div>
              <div className="quick-open-meta">
                <span
                  className="quick-open-path truncate"
                  title={`${n.root_name} / ${n.relative_path}`}
                >
                  {n.root_name} / {highlightMatch(n.relative_path, filter)}
                </span>
                <div className="quick-open-badges">
                  {n.categories.slice(0, 3).map((c) => (
                    <span
                      key={c.id}
                      className={`cat-chip kind-${c.kind}`}
                      title={c.name}
                    >
                      {c.name}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="quick-open-footer">
        <span><kbd className="kbd">↑↓</kbd> 選択</span>
        <span><kbd className="kbd">Enter</kbd> 開く</span>
        <span><kbd className="kbd">Esc</kbd> 閉じる</span>
        <span className="quick-open-footer-count">{filtered.length} / {notes.length} 件</span>
      </div>
    </NativeModal>
  );
};

function splitPathTail(fullPath: string): { prefix: string; tail: string } | null {
  const trimmedEnd = fullPath.replace(/[\\/]+$/, "");
  const sepIdx = Math.max(trimmedEnd.lastIndexOf("/"), trimmedEnd.lastIndexOf("\\"));
  if (sepIdx <= 0) return null;
  return {
    prefix: fullPath.slice(0, sepIdx),
    tail: fullPath.slice(sepIdx),
  };
}

export const FolderManagerModal: React.FC = () => {
  const folderModalVisible = useAppStore((s) => s.folderModalVisible);
  const setFolderModalVisible = useAppStore((s) => s.setFolderModalVisible);
  const roots = useAppStore((s) => s.roots);
  const selectedRootId = useAppStore((s) => s.selectedRootId);
  const setSelectedRootId = useAppStore((s) => s.setSelectedRootId);
  const addRootFolder = useAppStore((s) => s.addRootFolder);
  const addSampleFixtures = useAppStore((s) => s.addSampleFixtures);
  const updateRootFolder = useAppStore((s) => s.updateRootFolder);
  const removeRootFolder = useAppStore((s) => s.removeRootFolder);
  const isSyncing = useAppStore((s) => s.isSyncing);
  const errorBanner = useAppStore((s) => s.errorBanner);

  const titleId = useId();
  const [manualPath, setManualPath] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [readOnly, setReadOnly] = useState(false);
  const [mcpExposed, setMcpExposed] = useState(true);
  const [openInNewWindow, setOpenInNewWindow] = useState(false);

  const handleBrowse = async () => {
    const picked = await pickFolderDialog();
    if (picked) {
      setManualPath(picked);
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualPath.trim()) return;
    const added = await addRootFolder(
      {
        path: manualPath.trim(),
        display_name: displayName.trim() || undefined,
        read_only: readOnly,
        mcp_exposed: mcpExposed,
      },
      { openInNewWindow }
    );
    if (added) {
      setManualPath("");
      setDisplayName("");
      setFolderModalVisible(false);
    }
  };

  const handleOpenInCurrentWindow = async (rootId: string) => {
    const switched = await setSelectedRootId(rootId);
    if (switched) {
      setFolderModalVisible(false);
    }
  };

  const handleOpenInNewWindow = (rootId: string) => {
    void api
      .openMainWindow(rootId, false)
      .then(() => setFolderModalVisible(false))
      .catch((err) => {
        useAppStore.setState({ errorBanner: String(err) });
      });
  };

  return (
    <NativeModal
      open={folderModalVisible}
      onClose={() => setFolderModalVisible(false)}
      className="wide-modal"
      ariaLabelledBy={titleId}
    >
      <div className="modal-header">
        <div>
          <h3 id={titleId}>フォルダを開く</h3>
          <p className="modal-subtitle">
            既存のMarkdownフォルダを移動・コピーせず直接参照します。
          </p>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="閉じる"
          title="閉じる (Esc)"
          onClick={() => setFolderModalVisible(false)}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      {errorBanner && <div className="error-banner" role="alert">{errorBanner}</div>}
      <form className="folder-add-form" onSubmit={handleAdd}>
        <div className="form-row">
          <input
            type="text"
            autoFocus
            className="text-input flex-1"
            aria-label="フォルダパス"
            placeholder="/Users/.../Research またはフォルダパスを入力"
            value={manualPath}
            onChange={(e) => setManualPath(e.target.value)}
          />
          <button
            type="button"
            className="secondary-btn"
            onClick={handleBrowse}
          >
            <FolderPlus size={15} aria-hidden="true" />
            <span>フォルダ選択...</span>
          </button>
          <input
            type="text"
            className="text-input w-44"
            aria-label="表示名 (任意)"
            placeholder="表示名 (任意)"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </div>

        <div className="form-options-row">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={readOnly}
              onChange={(e) => setReadOnly(e.target.checked)}
            />
            <span>読み取り専用 (UIからの上書きを禁止)</span>
          </label>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={mcpExposed}
              onChange={(e) => setMcpExposed(e.target.checked)}
            />
            <span>外部AIエージェント (MCP/CLI) に公開</span>
          </label>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={openInNewWindow}
              onChange={(e) => setOpenInNewWindow(e.target.checked)}
            />
            <span>新しいウィンドウで開く</span>
          </label>
          <div className="form-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => void addSampleFixtures({ openInNewWindow })}
              title="Matcha-TTS / Flow Matching を含む検証用サンプルノートを登録"
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>サンプル研究ノート読込</span>
            </button>
            <button type="submit" className="primary-btn" disabled={isSyncing || !manualPath.trim()}>
              {isSyncing ? "読み込み中…" : openInNewWindow ? "別ウィンドウで開く" : "フォルダを開く"}
            </button>
          </div>
        </div>
      </form>

      <div
        className="roots-table-wrapper"
        tabIndex={0}
        role="region"
        aria-label="登録済みフォルダ一覧"
      >
        {roots.length === 0 ? (
          <div className="empty-hint">
            登録されているフォルダはありません。上のフォームまたは「サンプル研究ノート読込」から登録してください。
          </div>
        ) : (
          <table className="roots-table">
            <colgroup>
              <col className="roots-col-name" />
              <col className="roots-col-path" />
              <col className="roots-col-count" />
              <col className="roots-col-perm" />
              <col className="roots-col-mcp" />
              <col className="roots-col-actions" />
            </colgroup>
            <thead>
              <tr>
                <th>表示名</th>
                <th>保存場所</th>
                <th className="roots-col-count">ノート数</th>
                <th>編集権限</th>
                <th>MCP公開</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {roots.map((r) => {
                const pathParts = splitPathTail(r.canonical_path);
                return (
                <tr key={r.id}>
                  <th
                    scope="row"
                    className="roots-name-cell font-semibold"
                    title={r.display_name}
                  >
                    <span className="roots-name-text">{r.display_name}</span>
                  </th>
                  <td
                    className="mono-cell roots-path-cell"
                    title={r.canonical_path}
                  >
                    <span className="path-truncate">
                      {pathParts ? (
                        <>
                          <span className="path-truncate-prefix">{pathParts.prefix}</span>
                          <span className="path-truncate-leaf">{pathParts.tail}</span>
                        </>
                      ) : (
                        <span className="path-truncate-prefix">{r.canonical_path}</span>
                      )}
                    </span>
                  </td>
                  <td className="roots-count-cell">{r.note_count}件</td>
                  <td className="roots-perm-cell">
                    <button
                      type="button"
                      className={`chip-toggle ${
                        r.read_only ? "warn" : "ok"
                      }`}
                      title={
                        r.read_only
                          ? "クリックで編集可能に変更"
                          : "クリックで読み取り専用に変更"
                      }
                      onClick={() =>
                        void updateRootFolder({
                          id: r.id,
                          read_only: !r.read_only,
                        })
                      }
                    >
                      {r.read_only ? (
                        <>
                          <Lock size={12} aria-hidden="true" />
                          <span>読取専用</span>
                        </>
                      ) : (
                        <>
                          <Unlock size={12} aria-hidden="true" />
                          <span>編集可能</span>
                        </>
                      )}
                    </button>
                  </td>
                  <td className="roots-mcp-cell">
                    <button
                      type="button"
                      className={`chip-toggle ${
                        r.mcp_exposed ? "ok" : "muted"
                      }`}
                      title={
                        r.mcp_exposed
                          ? "クリックで外部AI (MCP/CLI) から非公開に変更"
                          : "クリックで外部AI (MCP/CLI) に公開"
                      }
                      onClick={() =>
                        void updateRootFolder({
                          id: r.id,
                          mcp_exposed: !r.mcp_exposed,
                        })
                      }
                    >
                      <Shield size={12} aria-hidden="true" />
                      <span>{r.mcp_exposed ? "MCP公開中" : "非公開"}</span>
                    </button>
                  </td>
                  <td className="roots-actions-cell">
                    <div className="roots-action-cell">
                      {r.id === selectedRootId ? (
                        <span className="chip-toggle ok roots-status-slot">表示中</span>
                      ) : (
                        <button
                          type="button"
                          className="secondary-btn mini roots-status-slot"
                          onClick={() => void handleOpenInCurrentWindow(r.id)}
                        >
                          開く
                        </button>
                      )}
                      <button
                        type="button"
                        className="secondary-btn mini"
                        title={`「${r.display_name}」を新しいウィンドウで開く`}
                        onClick={() => handleOpenInNewWindow(r.id)}
                      >
                        <AppWindow size={12} aria-hidden="true" />
                        <span>別ウィンドウ</span>
                      </button>
                      <button
                        type="button"
                        className="danger-icon-btn"
                        aria-label={`${r.display_name}の登録を解除`}
                        title="登録解除 (元ファイルは削除されません)"
                        onClick={() => void removeRootFolder(r.id)}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </NativeModal>
  );
};

export const ConflictResolutionModal: React.FC = () => {
  const conflictModal = useAppStore((s) => s.conflictModal);
  const dismissConflictModal = useAppStore((s) => s.dismissConflictModal);
  const reloadTabFromDisk = useAppStore((s) => s.reloadTabFromDisk);
  const saveTab = useAppStore((s) => s.saveTab);
  const saveTabAs = useAppStore((s) => s.saveTabAs);

  const titleId = useId();
  const [saveAsPath, setSaveAsPath] = useState("");

  useEffect(() => {
    if (conflictModal) {
      const base = conflictModal.relativePath.replace(/\.md$/i, "");
      setSaveAsPath(`${base}_conflict_copy.md`);
    }
  }, [conflictModal]);

  return (
    <NativeModal
      open={Boolean(conflictModal)}
      onClose={dismissConflictModal}
      lightDismiss={false}
      className="wide-modal conflict-modal"
      ariaLabelledBy={titleId}
    >
      {conflictModal && (
        <>
          <div className="modal-header conflict-header">
            <div className="conflict-title-row">
              <AlertOctagon size={22} aria-hidden="true" />
              <div>
                <h3 id={titleId}>外部ファイル更新との競合を検出しました</h3>
                <p className="modal-subtitle">
                  「{conflictModal.relativePath}」は VS Code または外部コーディングエージェントによって変更されています。無言で上書きせず、解決方法を選択してください。
                </p>
              </div>
            </div>
            <button
              type="button"
              className="icon-btn"
              aria-label="閉じる"
              title="閉じる (Esc)"
              onClick={dismissConflictModal}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          <div className="conflict-diff-grid">
            <div className="conflict-pane">
              <div className="conflict-pane-header">
                アプリの編集内容 (期待ハッシュ: {conflictModal.conflict.expected_hash.slice(0, 10)}...)
              </div>
              <pre className="conflict-code-preview">
                {conflictModal.draftContent}
              </pre>
            </div>
            <div className="conflict-pane">
              <div className="conflict-pane-header">
                ディスク上の最新内容 (現在ハッシュ: {conflictModal.conflict.actual_hash.slice(0, 10)}...)
              </div>
              <pre className="conflict-code-preview">
                {conflictModal.conflict.disk_content}
              </pre>
            </div>
          </div>

          <div className="conflict-actions-bar">
            <button
              type="button"
              autoFocus
              className="secondary-btn"
              onClick={() => void reloadTabFromDisk(conflictModal.tabId)}
            >
              ディスク上の最新内容で再読込 (自分の編集を破棄)
            </button>

            <div className="save-as-inline">
              <input
                type="text"
                className="text-input"
                aria-label="別名保存の相対パス"
                value={saveAsPath}
                onChange={(e) => setSaveAsPath(e.target.value)}
                placeholder="別名保存の相対パス..."
              />
              <button
                type="button"
                className="secondary-btn"
                disabled={!saveAsPath.trim()}
                onClick={() =>
                  void saveTabAs(conflictModal.tabId, saveAsPath.trim())
                }
              >
                別名で保存
              </button>
            </div>

            <button
              type="button"
              className="danger-btn"
              onClick={() => void saveTab(conflictModal.tabId, true)}
            >
              自分の編集で強制上書き
            </button>
          </div>
        </>
      )}
    </NativeModal>
  );
};

const CLI_EXAMPLES = `# 全フォルダ横断検索 (日本語FTS5 trigram + 1〜2文字フォールバック)
mdnotes search "Flow Matching" --category "speech_synthesis" --limit 20 --json

# ノート本文または指定セクションの取得
mdnotes read --id <note-id> --json

# GUI停止中のファイル変更をインデックスへ同期
mdnotes index sync --json`;

export const AgentMcpModal: React.FC = () => {
  const mcpModalVisible = useAppStore((s) => s.mcpModalVisible);
  const setMcpModalVisible = useAppStore((s) => s.setMcpModalVisible);
  const systemInfo = useAppStore((s) => s.systemInfo);
  const refreshAll = useAppStore((s) => s.refreshAll);

  const titleId = useId();
  const [backupJson, setBackupJson] = useState("");
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  const [copiedMcp, setCopiedMcp] = useState(false);
  const [copiedCli, setCopiedCli] = useState(false);

  const mcpSnippet = useMemo(
    () =>
      JSON.stringify(
        systemInfo?.mcp_config_snippet ?? {
          mcpServers: {
            mdnotes: {
              command: "mdnotes",
              args: ["mcp-stdio"],
            },
          },
        },
        null,
        2
      ),
    [systemInfo]
  );

  const handleCopyMcp = async () => {
    try {
      await navigator.clipboard.writeText(mcpSnippet);
      setCopiedMcp(true);
      setTimeout(() => setCopiedMcp(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleCopyCli = async () => {
    try {
      await navigator.clipboard.writeText(CLI_EXAMPLES);
      setCopiedCli(true);
      setTimeout(() => setCopiedCli(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleExportVirtualCategories = async () => {
    try {
      const exported = await api.exportVirtualCategories();
      setBackupJson(JSON.stringify(exported, null, 2));
      setBackupStatus(
        `仮想カテゴリー ${exported.mappings.length}件をJSONにエクスポートしました`
      );
    } catch (err) {
      setBackupStatus(`エラー: ${String(err)}`);
    }
  };

  const handleImportVirtualCategories = async () => {
    try {
      const parsed = JSON.parse(backupJson) as VirtualCategoriesExport;
      const count = await api.importVirtualCategories(parsed);
      setBackupStatus(`仮想カテゴリー ${count}件を復元しました`);
      await refreshAll();
    } catch (err) {
      setBackupStatus(`JSONインポート失敗: ${String(err)}`);
    }
  };

  return (
    <NativeModal
      open={mcpModalVisible}
      onClose={() => setMcpModalVisible(false)}
      className="wide-modal"
      ariaLabelledBy={titleId}
    >
      <div className="modal-header">
        <div>
          <h3 id={titleId}>
            <Terminal
              size={18}
              aria-hidden="true"
              style={{ display: "inline", marginRight: 8, verticalAlign: "-3px" }}
            />
            外部コーディングエージェント連携 (MCP / CLI) & バックアップ
          </h3>
          <p className="modal-subtitle">
            Codex・Antigravity・Claude Code から GUI を開かずに SQLite FTS5 インデックスを直接検索・参照できます。
          </p>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="閉じる"
          title="閉じる (Esc)"
          onClick={() => setMcpModalVisible(false)}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="mcp-modal-body">
        <div className="mcp-section">
          <div className="mcp-section-header">
            <strong>1. MCP Server 設定 (Codex / Antigravity / Claude Code)</strong>
            <button
              type="button"
              autoFocus
              className="code-copy-btn"
              onClick={handleCopyMcp}
            >
              {copiedMcp ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              <span>{copiedMcp ? "Copied" : "設定をコピー"}</span>
            </button>
          </div>
          <pre className="fallback-pre">{mcpSnippet}</pre>
          <div className="mcp-meta-info">
            <span>SQLite DB: <code>{systemInfo?.db_path ?? "Default OS AppData"}</code></span>
            <span>提供ツール: <code>search_notes</code>, <code>read_note</code>, <code>list_categories</code>, <code>list_notes</code>, <code>get_note_metadata</code>, <code>get_related_notes</code>, <code>sync_index</code>, <code>open_note</code></span>
          </div>
        </div>

        <div className="mcp-section">
          <div className="mcp-section-header">
            <strong>2. CLI コマンド例 (`mdnotes`)</strong>
            <button
              type="button"
              className="code-copy-btn"
              onClick={handleCopyCli}
            >
              {copiedCli ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              <span>{copiedCli ? "Copied" : "コマンドをコピー"}</span>
            </button>
          </div>
          <pre className="fallback-pre">{CLI_EXAMPLES}</pre>
        </div>

        <div className="mcp-section">
          <div className="mcp-section-header">
            <strong>3. 仮想カテゴリーの JSON エクスポート / インポート</strong>
            <div className="form-actions">
              <button
                type="button"
                className="secondary-btn"
                onClick={handleExportVirtualCategories}
              >
                <Download size={14} aria-hidden="true" />
                <span>JSONエクスポート</span>
              </button>
              <button
                type="button"
                className="secondary-btn"
                disabled={!backupJson.trim()}
                onClick={handleImportVirtualCategories}
              >
                <Upload size={14} aria-hidden="true" />
                <span>JSONインポート復元</span>
              </button>
            </div>
          </div>
          <textarea
            className="backup-textarea"
            aria-label="仮想カテゴリーJSON"
            rows={5}
            placeholder="「JSONエクスポート」を押すと、元ファイルを汚さないアプリ内仮想カテゴリーの対応表がここに出力されます..."
            value={backupJson}
            onChange={(e) => setBackupJson(e.target.value)}
          />
          {backupStatus && (
            <div className="backup-status-msg" role="status">{backupStatus}</div>
          )}
        </div>
      </div>
    </NativeModal>
  );
};
