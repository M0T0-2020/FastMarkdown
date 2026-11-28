import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { api } from "../api";
import type { FileMenuHandlers } from "./FileContextMenu";
import type { NoteSummary } from "../types";
import { compareMetadata, displayMetadata, displayModifiedTime } from "../metadata";

const modifiedKey = "\u0000file-mtime";
const columnLabel = (key: string) => key === modifiedKey ? "更新日時" : key;
const settingsKey = "fastmarkdown-metadata-layout";

function readLayout(): {hidden?: string[]; widths?: Record<string, number>} {
  try {
    const value = JSON.parse(localStorage.getItem(settingsKey) || "{}");
    return {
      hidden: Array.isArray(value.hidden) ? value.hidden.filter((v: unknown) => typeof v === "string") : [],
      widths: Object.fromEntries(Object.entries(value.widths || {}).filter(([,v]) => typeof v === "number" && v >= 80 && v <= 800).map(([key, value]) => [key, Number(value)])),
    };
  } catch { return {}; }
}

function writeLayout(hidden: string[], widths: Record<string, number>) {
  try {
    localStorage.setItem(settingsKey, JSON.stringify({ hidden, widths }));
  } catch {
    /* storage may be unavailable */
  }
}

const defaultWidth = (key: string) => key === "title" ? 360 : key === "category_label" ? 260 : /date|time|_at$/.test(key) ? 150 : 160;

export function MetadataTable({ rootId, notes, onOpen, onClose, fileMenuHandlers }: {fileMenuHandlers: FileMenuHandlers; rootId: string | null; notes: NoteSummary[]; onOpen: (id: string) => void; onClose: () => void}) {
  const [data, setData] = useState<Record<string, Record<string, unknown>>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState({key: "publish_date", descending: true});
  const [page, setPage] = useState(0);
  const [hidden, setHidden] = useState<string[]>(() => readLayout().hidden ?? []);
  const [widths, setWidths] = useState<Record<string, number>>(() => readLayout().widths ?? {});
  const [columnQuery, setColumnQuery] = useState("");
  const [wrap, setWrap] = useState(false);
  const columnMenu = useRef<HTMLDetailsElement>(null);
  const drag = useRef<{key: string; x: number; width: number} | null>(null);
  const latestLayoutRef = useRef({ hidden, widths });
  latestLayoutRef.current = { hidden, widths };

  const width = (key: string) => widths[key] ?? defaultWidth(key);
  const resize = (key: string, value: number, persistNow = true) => {
    const clamped = Math.max(80, Math.min(800, Math.round(value)));
    setWidths(w => {
      if (w[key] === clamped) return w;
      const next = { ...w, [key]: clamped };
      if (persistNow) writeLayout(latestLayoutRef.current.hidden, next);
      return next;
    });
  };

  // Persist hidden column toggles immediately (tests and users expect instant persistence)
  useEffect(() => {
    writeLayout(hidden, latestLayoutRef.current.widths);
  }, [hidden]);

  // Flush any in-progress column width changes on unmount
  useEffect(() => {
    return () => writeLayout(latestLayoutRef.current.hidden, latestLayoutRef.current.widths);
  }, []);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!columnMenu.current?.contains(event.target as Node)) columnMenu.current?.removeAttribute("open");
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && columnMenu.current?.open) {
        columnMenu.current.removeAttribute("open");
        columnMenu.current.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, []);

  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!rootId) {
      setData({});
      setLoading(false);
      setError("");
      return;
    }
    let cancelled = false;
    setLoading(true); setError("");
    api.listMetadata(rootId).then(rows => { if (!cancelled) setData(Object.fromEntries(rows.map(row => [row.id, row.fields ?? {}]))); })
      .catch(e => { if (!cancelled) setError(String(e?.message ?? e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => {cancelled = true;};
  }, [rootId, notes, revision]);

  const keys = useMemo(() => {
    const fields = new Set<string>();
    for (const n of notes) {
      const record = data[n.id];
      if (!record) continue;
      for (const k of Object.keys(record)) fields.add(k);
    }
    const preferred = ["publish_date", "category_label", "category", "confidence", "research_type", "maturity_score"];
    return [modifiedKey, ...preferred.filter(k => fields.has(k)), ...[...fields].filter(k => !preferred.includes(k)).sort()];
  }, [notes, data]);

  // Precompute formatted mtime and lowercased searchable text once per (notes, data) change
  const indexedRows = useMemo(() => {
    return notes.map((n) => {
      const fields = data[n.id] ?? {};
      const mtimeText = displayModifiedTime(n.mtime);
      const searchText = `${n.title} ${n.relative_path} ${mtimeText} ${Object.values(fields).map(displayMetadata).join(" ")}`.toLocaleLowerCase();
      return { note: n, fields, mtimeText, searchText };
    });
  }, [notes, data]);

  const rows = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const filtered = q
      ? indexedRows.filter((item) => item.searchText.includes(q))
      : indexedRows.slice();
    filtered.sort((a, b) =>
      compareMetadata(
        sort.key === "title" ? a.note.title : sort.key === modifiedKey ? a.note.mtime : a.fields[sort.key],
        sort.key === "title" ? b.note.title : sort.key === modifiedKey ? b.note.mtime : b.fields[sort.key],
        sort.descending
      ) || a.note.relative_path.localeCompare(b.note.relative_path)
    );
    return filtered;
  }, [indexedRows, query, sort]);

  const hiddenSet = useMemo(() => new Set(hidden), [hidden]);
  const columns = useMemo(() => keys.filter(k => !hiddenSet.has(k)), [keys, hiddenSet]);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(rows.length / 50) - 1));
  const pageRows = rows.slice(currentPage * 50, currentPage * 50 + 50);

  const header = (key: string, label: string) => <th key={key} scope="col" aria-sort={sort.key === key ? sort.descending ? "descending" : "ascending" : "none"}>
    <button type="button" className="metadata-sort" title={label} onClick={() => {setSort({key, descending: sort.key === key ? !sort.descending : false}); setPage(0);}}><span>{label}</span><span aria-hidden="true">{sort.key === key ? sort.descending ? "↓" : "↑" : "↕"}</span></button>
    <span className="metadata-resize" role="separator" aria-label={`${label}の列幅`} aria-orientation="vertical" aria-valuemin={80} aria-valuemax={800} aria-valuenow={width(key)} tabIndex={0}
      title="ドラッグで列幅を変更・ダブルクリックで標準幅・矢印キーでも調整"
      onPointerDown={e => { if (e.button !== 0) return; e.preventDefault(); drag.current = {key, x:e.clientX, width:width(key)}; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={e => { if (drag.current?.key === key) resize(key, drag.current.width + e.clientX - drag.current.x, false); }}
      onPointerUp={e => {
        drag.current = null;
        writeLayout(latestLayoutRef.current.hidden, latestLayoutRef.current.widths);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onPointerCancel={() => { if (drag.current) resize(key, drag.current.width, true); drag.current = null; }}
      onLostPointerCapture={() => { drag.current = null; }}
      onDoubleClick={() => resize(key, defaultWidth(key), true)}
      onKeyDown={e => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {e.preventDefault(); resize(key, width(key) + (e.key === "ArrowRight" ? 16 : -16), true);}
        if (e.key === "Home") {e.preventDefault(); resize(key, defaultWidth(key), true);}
      }} />
  </th>;

  return <section className="metadata-view" aria-label="ノートのメタデータ一覧">
    <div className="metadata-toolbar metadata-main-toolbar">
      <h2>メタデータ</h2><span className="metadata-count">{rows.length} 件</span>
      <label className="metadata-search">
        検索
        <span className="metadata-search-input-wrap">
          <input value={query} onChange={e => {setQuery(e.target.value); setPage(0);}} placeholder="タイトル・値を検索" />
          {query && (
            <button type="button" className="inline-clear-btn" aria-label="検索をクリア" title="クリア" onClick={() => { setQuery(""); setPage(0); }}>
              <X size={13} aria-hidden="true" />
            </button>
          )}
        </span>
      </label>
      <details className="metadata-columns" ref={columnMenu}><summary>表示するラベル ({columns.length})</summary><div>
        <label className="metadata-column-search">ラベルを検索<input value={columnQuery} onChange={e => setColumnQuery(e.target.value)} placeholder="publish_date など" /></label>
        <div className="metadata-column-actions"><button type="button" onClick={() => setHidden([])}>すべて表示</button><button type="button" onClick={() => setHidden(keys)}>ノート名のみ</button></div>
        <div className="metadata-column-list">
          <label><input type="checkbox" checked disabled />ノート（固定）</label>
          {keys.filter(k => columnLabel(k).toLocaleLowerCase().includes(columnQuery.toLocaleLowerCase())).map(k => <label key={k}><input type="checkbox" checked={!hiddenSet.has(k)} onChange={() => setHidden(h => h.includes(k) ? h.filter(x => x !== k) : [...h,k])} /><span title={columnLabel(k)}>{columnLabel(k)}</span></label>)}
          {!keys.some(k => columnLabel(k).toLocaleLowerCase().includes(columnQuery.toLocaleLowerCase())) && <p>一致するラベルがありません</p>}
        </div>
        <button type="button" onClick={() => { setWidths({}); writeLayout(latestLayoutRef.current.hidden, {}); }}>列幅をリセット</button>
      </div></details>
      <button type="button" aria-pressed={wrap} onClick={() => setWrap(v => !v)}>折り返し</button>
      <button type="button" title="メタデータを再読み込み" onClick={() => setRevision(x => x + 1)}>更新</button>
      <button type="button" onClick={onClose}>本文に戻る</button>
    </div>
    {loading ? <p role="status" className="empty-hint">メタデータを読み込んでいます…</p> : error ? <p role="alert" className="empty-hint">読み込めませんでした: {error} <button type="button" onClick={() => setRevision(x => x+1)}>再試行</button></p> : <>
      <div className={`metadata-scroll ${wrap ? "metadata-wrap" : ""}`} tabIndex={0} role="region" aria-label="メタデータ表"><table style={{width: width("title") + columns.reduce((sum,k) => sum + width(k),0)}}>
        <colgroup><col style={{width:width("title")}} />{columns.map(k => <col key={k} style={{width:width(k)}} />)}</colgroup>
        <thead><tr>{header("title", "ノート")}{columns.map(k => header(k,columnLabel(k)))}</tr></thead>
        <tbody>{pageRows.map(({ note: n, fields, mtimeText }) => <tr key={n.id}>
          <th scope="row"><button type="button" title={`${n.title}\n${n.root_name}/${n.relative_path}`} onClick={() => onOpen(n.id)} {...fileMenuHandlers(n, n.id)}>{n.title}</button></th>
          {columns.map(k => {
            const val = k === modifiedKey ? mtimeText : displayMetadata(fields[k]);
            return <td key={k} title={val || "値なし"}>{val || "—"}</td>;
          })}
        </tr>)}</tbody></table>{!rows.length && <p className="empty-hint">一致するノートがありません。検索やフォルダ・タグ条件を変更してください。</p>}</div>
      <div className="metadata-toolbar metadata-footer" aria-live="polite"><span>{rows.length} 件 · {currentPage + 1} / {Math.max(1, Math.ceil(rows.length/50))} ページ</span><button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage-1)}>前へ</button><button type="button" disabled={(currentPage+1)*50 >= rows.length} onClick={() => setPage(currentPage+1)}>次へ</button></div>
    </>}
  </section>;
}

export default MetadataTable;
