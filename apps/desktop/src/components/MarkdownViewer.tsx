import React, { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import type { Components, UrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkFrontmatter from "remark-frontmatter";
import remarkMath from "remark-math";
import "katex/dist/katex.min.css";
import { Check, ChevronDown, Copy, Code2, Eye, AlertTriangle, Maximize2 } from "lucide-react";
import {
  createLruCache,
  hasMathSyntax,
  preloadKatexFonts,
  renderKatexToHtml,
} from "../katexRenderer";
import { rehypeWrapMixedInlineText } from "../rehypeWrapMixedInlineText";
import { MermaidViewer } from "./MermaidViewer";
import { ImageLightbox } from "./ImageLightbox";
import { SelectionAnnotationBar } from "./SelectionAnnotationBar";
import {
  applyAnnotationHighlights,
  clearAnnotationHighlights,
  collectPreviewTextIndex,
  findAnnotationAtPoint,
  offsetsToDomRange,
  type ResolvedAnnotationItem,
} from "./annotationDom";
import { ANNOTATION_KIND_META, resolveQuoteOffsets } from "../annotations";
import {
  computeFoldedBlockIndices,
  computeOutlineFoldTargets,
  findAncestorFoldedHeadings,
  type ArticleBlockDescriptor,
} from "../readingPreferences";
import { api, isTauriRuntime } from "../api";
import { parseRelativeMarkdownLink } from "../markdownLinks";
import { getLiveScrollTop } from "../store";
import type { CreateAnnotationInput, FoldCommand, NoteAnnotation, SectionHeading } from "../types";

const EMPTY_ANNOTATIONS: NoteAnnotation[] = [];

interface DomArticleBlock extends ArticleBlockDescriptor {
  el: HTMLElement;
}

function getArticleBlocks(article: HTMLElement): DomArticleBlock[] {
  const blocks: DomArticleBlock[] = [];
  const children = Array.from(article.children);
  for (let i = 0; i < children.length; i++) {
    const el = children[i];
    if (!(el instanceof HTMLElement)) continue;
    if (el.classList.contains("frontmatter-card")) continue;
    const headingLevel = Number(el.dataset.headingLevel || 0);
    blocks.push({ el, index: i, headingLevel });
  }
  return blocks;
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif|svg\+xml)[;,]/i;

const markdownUrlTransform: UrlTransform = (url, key, node) => {
  if (key === "src" && node.tagName === "img" && SAFE_DATA_IMAGE_RE.test(url)) {
    return url;
  }
  return defaultUrlTransform(url);
};

const shikiHtmlCache = createLruCache<string>(200);
const mermaidSvgCache = createLruCache<string>(60);
const relativeAssetCache = createLruCache<string>(100);

// Normalize \[ ... \] and \( ... \) into $$ ... $$ and $ ... $ outside code blocks
function normalizeLatexDelimiters(markdown: string): string {
  if (!markdown.includes("\\[") && !markdown.includes("\\(")) {
    return markdown;
  }
  const lines = markdown.split("\n");
  let inFence = false;
  const out: string[] = [];

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    const replaced = line
      .replace(/\\\[/g, "$$$$")
      .replace(/\\\]/g, "$$$$")
      .replace(/\\\(/g, "$")
      .replace(/\\\)/g, "$");
    out.push(replaced);
  }

  return out.join("\n");
}

// remark-math parses a single-line $$...$$ paragraph as inline math.
type MarkdownNode = {
  type: string;
  children?: MarkdownNode[];
  position?: { start: { offset?: number } };
  data?: object;
};

function remarkDisplayMathParagraphs() {
  return (tree: MarkdownNode, file: { value: unknown }) => {
    const source = String(file.value);

    function visit(node: MarkdownNode) {
      if (node.type === "paragraph" && node.children?.length === 1) {
        const math = node.children[0];
        const offset = math.position?.start.offset;
        if (math.type === "inlineMath" && offset !== undefined && source.startsWith("$$", offset)) {
          math.data = {
            ...math.data,
            hProperties: { className: ["language-math", "math-display"] },
          };
        }
      }

      node.children?.forEach(visit);
    }

    visit(tree);
  };
}

// Hoisted plugin tuples keep ReactMarkdown stable across renders.
const REMARK_PLUGINS: any[] = [
  remarkFrontmatter,
  remarkGfm,
  remarkMath,
  remarkDisplayMathParagraphs,
];
const REHYPE_PLUGINS: any[] = [rehypeWrapMixedInlineText];

const KatexMath = React.memo(function KatexMath({
  latex,
  displayMode,
}: {
  latex: string;
  displayMode: boolean;
}) {
  const rendered = renderKatexToHtml(latex, displayMode);
  if (rendered.wrapperKind === "error") {
    return (
      <span
        className="katex-error"
        style={{ color: "#cc0000" }}
        title={rendered.errorTitle}
      >
        {latex}
      </span>
    );
  }
  return (
    <span
      className={rendered.wrapperKind === "display" ? "katex-display" : "katex"}
      role="math"
      aria-label={latex}
      dangerouslySetInnerHTML={{ __html: rendered.innerHtml }}
    />
  );
});

// Fine-grained on-demand Shiki highlighter using shiki/core + JS RegExp engine
// (avoids bundling 200+ unused grammars, themes, and the 622KB Oniguruma WASM module)
const SHIKI_LANG_ALIASES: Record<string, string> = {
  py: "python",
  python3: "python",
  rs: "rust",
  ts: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  shellscript: "bash",
  yml: "yaml",
  md: "markdown",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  h: "c",
  golang: "go",
  docker: "dockerfile",
  rb: "ruby",
  kt: "kotlin",
  cs: "csharp",
  "c#": "csharp",
  svg: "xml",
};

const SHIKI_LANG_LOADERS: Record<string, () => Promise<any>> = {
  python: () => import("shiki/langs/python.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  bash: () => import("shiki/langs/bash.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  dockerfile: () => import("shiki/langs/dockerfile.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  ini: () => import("shiki/langs/ini.mjs"),
};

function resolveShikiLang(raw: string): string {
  const lower = raw.toLowerCase().trim();
  const canonical = SHIKI_LANG_ALIASES[lower] ?? lower;
  return canonical in SHIKI_LANG_LOADERS ? canonical : "text";
}

let shikiHighlighterPromise: Promise<any> | null = null;
const langLoadPromises = new Map<string, Promise<void>>();

function getShikiHighlighter() {
  if (!shikiHighlighterPromise) {
    shikiHighlighterPromise = Promise.all([
      import("shiki/core"),
      import("shiki/engine/javascript"),
      import("shiki/themes/github-dark-high-contrast.mjs"),
    ]).then(([core, engineMod, themeMod]) =>
      core.createHighlighterCore({
        themes: [themeMod.default],
        langs: [],
        engine: engineMod.createJavaScriptRegexEngine({ forgiving: true }),
      })
    );
  }
  return shikiHighlighterPromise;
}

async function highlightCode(code: string, rawLanguage: string): Promise<string> {
  const lang = resolveShikiLang(rawLanguage);
  const cacheKey = `${lang}\u0000${code}`;
  const cached = shikiHtmlCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const highlighter = await getShikiHighlighter();
  if (lang !== "text") {
    const loaded: string[] = highlighter.getLoadedLanguages();
    if (!loaded.includes(lang)) {
      let loadPromise = langLoadPromises.get(lang);
      if (!loadPromise) {
        const loader = SHIKI_LANG_LOADERS[lang];
        loadPromise = loader()
          .then((mod) => highlighter.loadLanguage(mod.default ?? mod))
          .catch(() => {
            langLoadPromises.delete(lang);
          });
        langLoadPromises.set(lang, loadPromise);
      }
      await loadPromise;
    }
  }

  const effectiveLang = highlighter.getLoadedLanguages().includes(lang) ? lang : "text";
  const html: string = highlighter.codeToHtml(code, {
    lang: effectiveLang,
    theme: "github-dark-high-contrast",
  });
  shikiHtmlCache.set(cacheKey, html);
  return html;
}

const ShikiCodeBlock: React.FC<{ code: string; language: string }> = ({
  code,
  language,
}) => {
  const cacheKey = `${resolveShikiLang(language)}\u0000${code}`;
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(
    () => shikiHtmlCache.get(cacheKey) ?? null
  );
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>();

  useEffect(() => {
    const cached = shikiHtmlCache.get(cacheKey);
    if (cached !== undefined) {
      setHighlightedHtml(cached);
      return;
    }
    let cancelled = false;
    highlightCode(code, language)
      .then((html) => {
        if (!cancelled) setHighlightedHtml(html);
      })
      .catch(() => {
        // Fallback to plain pre/code if Shiki fails
      });
    return () => {
      cancelled = true;
    };
  }, [cacheKey, code, language]);

  useEffect(() => () => clearTimeout(copyTimerRef.current), []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className="code-block-wrapper">
      <div className="code-block-header">
        <span className="code-lang-badge">{language || "text"}</span>
        <button
          type="button"
          className="code-copy-btn"
          onClick={handleCopy}
          title="コードをコピー"
          aria-label={copied ? "コピーしました" : "コードをコピー"}
        >
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      {highlightedHtml ? (
        <div
          className="shiki-container"
          dangerouslySetInnerHTML={{ __html: highlightedHtml }}
        />
      ) : (
        <pre className="fallback-pre">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
};

let mermaidInitialized = false;
const MermaidBlock: React.FC<{ chart: string }> = ({ chart }) => {
  const uniqueId = useId().replace(/:/g, "-");
  const [svgHtml, setSvgHtml] = useState<string | null>(
    () => mermaidSvgCache.get(chart) ?? null
  );
  const [error, setError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    const cached = mermaidSvgCache.get(chart);
    if (cached !== undefined) {
      setSvgHtml(cached);
      setError(null);
      return;
    }
    let cancelled = false;
    import("mermaid")
      .then(async (mod) => {
        if (cancelled) return;
        const mermaid = mod.default;
        if (!mermaidInitialized) {
          mermaid.initialize({
            startOnLoad: false,
            theme: "default",
            securityLevel: "strict",
            suppressErrorRendering: true,
            // Use the bundled KaTeX CSS/fonts for consistent WebKit and Chromium math.
            forceLegacyMathML: true,
            fontFamily: "Inter, system-ui, sans-serif",
          });
          mermaidInitialized = true;
        }
        // Mermaid needs an attached SVG to measure labels during rendering.
        const renderHost = document.createElement("div");
        renderHost.className = "mermaid-render-host";
        renderHost.setAttribute("aria-hidden", "true");
        document.body.append(renderHost);
        try {
          const { svg } = await mermaid.render(`mermaid${uniqueId}`, chart, renderHost);
          mermaidSvgCache.set(chart, svg);
          if (!cancelled) {
            setSvgHtml(svg);
            setError(null);
          }
        } finally {
          renderHost.remove();
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [chart, uniqueId]);

  return (
    <div className="mermaid-block-wrapper">
      <div className="code-block-header">
        <span className="code-lang-badge">Mermaid Diagram</span>
        <button type="button" className="code-copy-btn" onClick={() => setShowSource((s) => !s)}>
          {showSource ? <Eye size={14} aria-hidden="true" /> : <Code2 size={14} aria-hidden="true" />}
          <span>{showSource ? "図を表示" : "ソース確認"}</span>
        </button>
      </div>
      {error ? (
        <div className="mermaid-error-box">
          <details>
            <summary className="mermaid-error-title">
              <AlertTriangle size={14} aria-hidden="true" />
              Mermaid 図を描画できませんでした
            </summary>
            <pre className="fallback-pre">{error}</pre>
          </details>
          {showSource && <pre className="fallback-pre"><code>{chart}</code></pre>}
        </div>
      ) : showSource ? (
        <pre className="fallback-pre">
          <code>{chart}</code>
        </pre>
      ) : svgHtml ? (
        <MermaidViewer svgHtml={svgHtml} />
      ) : (
        <div className="mermaid-loading">ダイアグラムを描画中...</div>
      )}
    </div>
  );
};

interface LightboxImage {
  src: string;
  alt: string;
  label: string;
}

const InsideLinkContext = React.createContext(false);

const SafeMarkdownImage: React.FC<{
  noteId: string;
  src?: string;
  alt?: string;
  onOpenImage?: (image: LightboxImage) => void;
}> = ({ noteId, src, alt, onOpenImage }) => {
  const insideLink = useContext(InsideLinkContext);
  const assetKey = src ? `${noteId}\u0000${src}` : "";
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(() => {
    if (!src) return null;
    if (src.startsWith("data:image/")) return src;
    return relativeAssetCache.get(assetKey) ?? null;
  });
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    if (!src) return;
    if (src.startsWith("data:image/")) {
      setResolvedSrc(src);
      return;
    }
    if (
      src.startsWith("http://") ||
      src.startsWith("https://") ||
      src.startsWith("file://") ||
      src.startsWith("javascript:")
    ) {
      setFailed(`外部または非許可スキームの画像はブロックされました: ${src}`);
      return;
    }

    const cached = relativeAssetCache.get(assetKey);
    if (cached) {
      setResolvedSrc(cached);
      setFailed(null);
      return;
    }

    let cancelled = false;
    api
      .resolveRelativeAsset(noteId, src)
      .then((dataUri) => {
        relativeAssetCache.set(assetKey, dataUri);
        if (!cancelled) {
          setResolvedSrc(dataUri);
          setFailed(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const msg =
            err && typeof err === "object" && "message" in err
              ? String((err as any).message)
              : String(err);
          setFailed(msg);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [assetKey, noteId, src]);

  if (failed) {
    return (
      <span className="blocked-image-chip" title={failed}>
        <AlertTriangle size={14} aria-hidden="true" />
        <span>画像読込制限: {alt || src}</span>
      </span>
    );
  }

  if (!resolvedSrc) {
    return <span className="image-loading-chip">画像読込中 ({alt || src})...</span>;
  }

  if (insideLink || !onOpenImage) {
    return (
      <img
        src={resolvedSrc}
        alt={alt || ""}
        className="markdown-inline-image"
        loading="lazy"
        decoding="async"
      />
    );
  }

  const label = alt || src || "画像";
  return (
    <button
      type="button"
      className="markdown-image-trigger"
      aria-label={`${label}を拡大表示`}
      title="クリックして拡大表示"
      onClick={() =>
        onOpenImage({
          src: resolvedSrc,
          alt: alt || "",
          label,
        })
      }
    >
      <img
        src={resolvedSrc}
        alt={alt || ""}
        className="markdown-inline-image"
        loading="lazy"
        decoding="async"
      />
      <span className="markdown-image-zoom-hint" aria-hidden="true">
        <Maximize2 size={14} />
      </span>
    </button>
  );
};

function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-");
}

interface MarkdownViewerProps {
  active?: boolean;
  tabId?: string;
  noteId: string;
  content: string;
  frontmatter: Record<string, unknown>;
  sections: SectionHeading[];
  scrollTop: number;
  targetLine: number | null;
  targetHeading: string | null;
  targetAnnotationId?: string | null;
  annotations?: NoteAnnotation[];
  activeAnnotationId?: string | null;
  foldCommand?: FoldCommand | null;
  onScrollChange: (scrollTop: number) => void;
  onTargetReached: () => void;
  onActiveHeadingChange?: (headingText: string | null) => void;
  onOpenNote?: (noteId: string, options?: { heading?: string | null }) => void | Promise<void>;
  onAnnotationCreate?: (input: CreateAnnotationInput) => Promise<NoteAnnotation | null>;
  onAnnotationSelect?: (annotationId: string) => void;
  onUnresolvedAnnotationsChange?: (noteId: string, unresolvedIds: string[]) => void;
  onFoldSummaryChange?: (summary: {
    foldedCount: number;
    foldableCount: number;
    foldedHeadings: string[];
  }) => void;
  onReadingProgressChange?: (progress: { ratio: number; scrollable: boolean }) => void;
}

interface MarginPinItem {
  annotation: NoteAnnotation;
  top: number;
}

export const MarkdownViewer: React.FC<MarkdownViewerProps> = ({
  active = true,
  tabId,
  noteId,
  content,
  frontmatter,
  sections,
  scrollTop,
  targetLine,
  targetHeading,
  targetAnnotationId = null,
  annotations = EMPTY_ANNOTATIONS,
  activeAnnotationId = null,
  foldCommand = null,
  onScrollChange,
  onTargetReached,
  onActiveHeadingChange,
  onOpenNote,
  onAnnotationCreate,
  onAnnotationSelect,
  onUnresolvedAnnotationsChange,
  onFoldSummaryChange,
  onReadingProgressChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const headingsRef = useRef<HTMLElement[]>([]);
  const headingOffsetsRef = useRef<Array<{ heading: string; top: number }>>([]);
  const spyFrameRef = useRef<number | null>(null);
  const lastActiveHeadingRef = useRef<string | null>(null);
  const resolvedAnnotationsRef = useRef<ResolvedAnnotationItem[]>([]);
  const ownsHighlightsRef = useRef(false);
  const lastUnresolvedKeyRef = useRef<string | null>(null);
  const lastFoldSummaryKeyRef = useRef<string | null>(null);
  const lastAppliedFoldCommandIdRef = useRef<number>(0);
  const lastProgressRef = useRef<{ ratio: number; scrollable: boolean } | null>(null);
  const [foldedHeadingIndices, setFoldedHeadingIndices] = useState<Set<number>>(() => new Set());
  const foldedHeadingIndicesRef = useRef(foldedHeadingIndices);
  foldedHeadingIndicesRef.current = foldedHeadingIndices;
  const [marginPins, setMarginPins] = useState<MarginPinItem[]>([]);
  const [lightboxImage, setLightboxImage] = useState<LightboxImage | null>(null);
  const handleOpenImage = useCallback((img: LightboxImage) => setLightboxImage(img), []);
  const handleCloseLightbox = useCallback(() => setLightboxImage(null), []);
  const normalizedContent = useMemo(
    () => normalizeLatexDelimiters(content),
    [content]
  );

  const getArticleElement = useCallback((): HTMLElement | null => {
    if (articleRef.current?.isConnected) return articleRef.current;
    const found = containerRef.current?.querySelector<HTMLElement>(".markdown-article") ?? null;
    articleRef.current = found;
    return found;
  }, []);

  // Restore scrollTop on mount / tab switch when no explicit jump is pending
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!active || !el || targetLine !== null || targetHeading !== null || targetAnnotationId) return;
    const saved = tabId ? getLiveScrollTop(tabId) : undefined;
    el.scrollTop = saved ?? scrollTop;
  }, [active, noteId, tabId]);

  // Cache heading nodes per document change instead of running querySelectorAll on every scroll frame
  useEffect(() => {
    headingOffsetsRef.current = [];
    const el = containerRef.current;
    if (!active || !el) {
      headingsRef.current = [];
      return;
    }
    headingsRef.current = Array.from(el.querySelectorAll<HTMLElement>("[data-heading]"));
  }, [active, noteId, normalizedContent]);

  // Preload KaTeX fonts once when an active document contains math syntax
  useEffect(() => {
    if (active && hasMathSyntax(content)) {
      void preloadKatexFonts();
    }
  }, [active, content]);

  // Reset section folds when document changes
  useEffect(() => {
    setFoldedHeadingIndices(new Set());
    lastAppliedFoldCommandIdRef.current = 0;
    lastFoldSummaryKeyRef.current = null;
  }, [noteId, normalizedContent]);

  // Apply external bulk fold commands (expand-all / outline-h2 / collapse-all)
  useEffect(() => {
    if (!active || !foldCommand || foldCommand.id === lastAppliedFoldCommandIdRef.current) return;
    const article = getArticleElement();
    if (!article) return;
    lastAppliedFoldCommandIdRef.current = foldCommand.id;
    const blocks = getArticleBlocks(article);
    setFoldedHeadingIndices(computeOutlineFoldTargets(blocks, foldCommand.type));
  }, [active, foldCommand, getArticleElement]);

  const revealElementIfFolded = useCallback(
    (targetEl: Element) => {
      const article = getArticleElement();
      if (!article) return;
      const blocks = getArticleBlocks(article);
      const block = blocks.find((b) => b.el === targetEl || b.el.contains(targetEl));
      if (!block) return;
      const current = foldedHeadingIndicesRef.current;
      const toUnfold = findAncestorFoldedHeadings(blocks, block.index, current);
      if (block.headingLevel > 0 && current.has(block.index)) {
        toUnfold.push(block.index);
      }
      if (toUnfold.length === 0) return;

      const next = new Set(current);
      for (const idx of toUnfold) next.delete(idx);
      const { hiddenIndices } = computeFoldedBlockIndices(blocks, next);
      for (const b of blocks) {
        if (!hiddenIndices.has(b.index) && b.el.dataset.sectionFolded === "true") {
          b.el.removeAttribute("hidden");
          delete b.el.dataset.sectionFolded;
        }
      }
      setFoldedHeadingIndices(next);
    },
    [getArticleElement]
  );

  // Sync DOM folding attributes and hidden="until-found" without remounting ReactMarkdown children
  useLayoutEffect(() => {
    if (!active) {
      lastFoldSummaryKeyRef.current = "";
      return;
    }
    const article = getArticleElement();
    if (!article) return;
    const blocks = getArticleBlocks(article);
    const { hiddenIndices, hiddenCountByHeading } = computeFoldedBlockIndices(
      blocks,
      foldedHeadingIndices
    );
    const foldableTargets = computeOutlineFoldTargets(blocks, "collapse-all");
    const supportsUntilFound = "onbeforematch" in HTMLElement.prototype;
    const foldedHeadings: string[] = [];

    for (const block of blocks) {
      if (hiddenIndices.has(block.index)) {
        if (supportsUntilFound) {
          block.el.setAttribute("hidden", "until-found");
        } else {
          block.el.hidden = true;
        }
        block.el.dataset.sectionFolded = "true";
      } else if (block.el.dataset.sectionFolded === "true" || block.el.hasAttribute("hidden")) {
        block.el.removeAttribute("hidden");
        delete block.el.dataset.sectionFolded;
      }

      if (block.headingLevel > 0) {
        const isFolded = foldedHeadingIndices.has(block.index);
        const hiddenCount = hiddenCountByHeading.get(block.index) ?? 0;
        const canFold = foldableTargets.has(block.index);
        const headingText = block.el.dataset.heading || "セクション";

        if (isFolded && hiddenCount > 0) {
          block.el.dataset.folded = "true";
          block.el.dataset.foldedCount = String(hiddenCount);
          foldedHeadings.push(headingText);
        } else {
          delete block.el.dataset.folded;
          delete block.el.dataset.foldedCount;
        }

        const btn = block.el.querySelector<HTMLButtonElement>("button[data-fold-trigger]");
        if (btn) {
          btn.disabled = !canFold;
          btn.setAttribute("aria-expanded", isFolded && hiddenCount > 0 ? "false" : "true");
          btn.setAttribute(
            "aria-label",
            isFolded && hiddenCount > 0
              ? `「${headingText}」セクションを展開`
              : `「${headingText}」セクションを折りたたむ`
          );
        }
      }
    }

    if (!active) {
      lastFoldSummaryKeyRef.current = "";
    } else if (onFoldSummaryChange) {
      const key = `${foldedHeadings.length}\0${foldableTargets.size}\0${foldedHeadings.join("\0")}`;
      if (lastFoldSummaryKeyRef.current !== key) {
        lastFoldSummaryKeyRef.current = key;
        onFoldSummaryChange({
          foldedCount: foldedHeadings.length,
          foldableCount: foldableTargets.size,
          foldedHeadings,
        });
      }
    }
  }, [active, noteId, normalizedContent, foldedHeadingIndices, getArticleElement, onFoldSummaryChange]);

  // Expand folded section automatically when browser Find-in-page matches hidden="until-found" content
  useEffect(() => {
    if (!active) return;
    const article = getArticleElement();
    if (!article) return;

    const onBeforeMatch = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const blocks = getArticleBlocks(article);
      const matchedBlock = blocks.find((b) => b.el === target || b.el.contains(target));
      if (!matchedBlock) return;
      setFoldedHeadingIndices((prev) => {
        const ancestors = findAncestorFoldedHeadings(blocks, matchedBlock.index, prev);
        if (ancestors.length === 0) return prev;
        const next = new Set(prev);
        for (const idx of ancestors) next.delete(idx);
        return next;
      });
    };

    article.addEventListener("beforematch", onBeforeMatch);
    return () => article.removeEventListener("beforematch", onBeforeMatch);
  }, [active, noteId, normalizedContent, getArticleElement]);

  // Cache scroll-content Y offsets for headings so scroll-spy avoids per-frame layout reads
  const recomputeHeadingOffsets = useCallback(() => {
    const el = containerRef.current;
    if (!active || !el || !el.isConnected) {
      headingOffsetsRef.current = [];
      return;
    }
    let headings = headingsRef.current;
    if (headings.length === 0 || !headings[0].isConnected) {
      headings = Array.from(el.querySelectorAll<HTMLElement>("[data-heading]"));
      headingsRef.current = headings;
    }
    if (headings.length === 0) {
      headingOffsetsRef.current = [];
      return;
    }

    const containerTop = el.getBoundingClientRect().top;
    const baseScrollTop = el.scrollTop;
    const offsets: Array<{ heading: string; top: number }> = [];
    for (const h of headings) {
      if (h.dataset.sectionFolded === "true") continue;
      offsets.push({
        heading: h.dataset.heading ?? "",
        top: h.getBoundingClientRect().top - containerTop + baseScrollTop,
      });
    }
    headingOffsetsRef.current = offsets;
  }, [active]);

  // Compute active heading for outline scroll-spy
  const updateScrollSpy = useCallback(() => {
    if (!onActiveHeadingChange || !active) return;
    const el = containerRef.current;
    if (!el) return;
    if (headingOffsetsRef.current.length === 0) {
      recomputeHeadingOffsets();
    }
    const entries = headingOffsetsRef.current;
    if (entries.length === 0) return;

    const threshold = el.scrollTop + 72;
    let current: string | null = entries[0].heading ?? null;
    for (const entry of entries) {
      if (entry.top <= threshold) {
        current = entry.heading ?? current;
      } else {
        break;
      }
    }
    if (current !== lastActiveHeadingRef.current) {
      lastActiveHeadingRef.current = current;
      onActiveHeadingChange(current);
    }
  }, [active, onActiveHeadingChange, recomputeHeadingOffsets]);

  const updateReadingProgress = useCallback(() => {
    if (!active) return;
    const el = containerRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    const scrollable = maxScroll > 24;
    const ratio = scrollable ? Math.max(0, Math.min(1, el.scrollTop / maxScroll)) : 1;
    const nextScrollable = scrollable ? "true" : "false";
    if (el.dataset.scrollable !== nextScrollable) {
      el.dataset.scrollable = nextScrollable;
    }
    if (!onReadingProgressChange) return;
    const prev = lastProgressRef.current;
    if (
      !prev ||
      prev.scrollable !== scrollable ||
      Math.abs(prev.ratio - ratio) >= 0.004
    ) {
      lastProgressRef.current = { ratio, scrollable };
      onReadingProgressChange({ ratio, scrollable });
    }
  }, [active, onReadingProgressChange]);

  useEffect(() => {
    headingOffsetsRef.current = [];
    if (!active) {
      lastProgressRef.current = null;
      return;
    }
    let resizeFrame: number | null = null;
    const frame = requestAnimationFrame(() => {
      recomputeHeadingOffsets();
      updateScrollSpy();
      updateReadingProgress();
    });
    const inner = innerRef.current;
    const viewport = containerRef.current;
    let resizeObserver: ResizeObserver | undefined;
    if (inner && viewport && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        if (resizeFrame !== null) return;
        resizeFrame = requestAnimationFrame(() => {
          resizeFrame = null;
          recomputeHeadingOffsets();
          updateScrollSpy();
          updateReadingProgress();
        });
      });
      resizeObserver.observe(inner);
      resizeObserver.observe(viewport);
    }
    return () => {
      cancelAnimationFrame(frame);
      if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
      resizeObserver?.disconnect();
      if (spyFrameRef.current !== null) {
        cancelAnimationFrame(spyFrameRef.current);
        spyFrameRef.current = null;
      }
    };
  }, [
    active,
    noteId,
    normalizedContent,
    foldedHeadingIndices,
    recomputeHeadingOffsets,
    updateScrollSpy,
    updateReadingProgress,
  ]);

  // Resolve and paint non-destructive study annotations on the active preview
  useEffect(() => {
    const viewport = containerRef.current;
    const inner = innerRef.current;
    const article = getArticleElement();

    if (!active || !viewport || !inner || !article) {
      resolvedAnnotationsRef.current = [];
      setMarginPins([]);
      if (ownsHighlightsRef.current) {
        clearAnnotationHighlights(inner);
        ownsHighlightsRef.current = false;
      }
      return;
    }

    if (annotations.length === 0) {
      resolvedAnnotationsRef.current = [];
      setMarginPins([]);
      if (lastUnresolvedKeyRef.current !== "") {
        lastUnresolvedKeyRef.current = "";
        onUnresolvedAnnotationsChange?.(noteId, []);
      }
      if (ownsHighlightsRef.current) {
        clearAnnotationHighlights(inner);
        ownsHighlightsRef.current = false;
      }
      return;
    }

    let cleanupHighlights: (() => void) | undefined;
    let rafId: number | null = null;
    let disposed = false;

    const resolveAndPaint = () => {
      if (disposed) return;
      const index = collectPreviewTextIndex(article);
      const resolved: ResolvedAnnotationItem[] = [];
      const unresolvedIds: string[] = [];

      for (const ann of annotations) {
        const offsets = resolveQuoteOffsets(index.text, ann);
        if (!offsets) {
          unresolvedIds.push(ann.id);
          continue;
        }
        const range = offsetsToDomRange(index, offsets.start, offsets.end);
        if (!range) {
          unresolvedIds.push(ann.id);
          continue;
        }
        resolved.push({
          annotation: ann,
          range,
          start: offsets.start,
          end: offsets.end,
        });
      }

      resolvedAnnotationsRef.current = resolved;
      if (foldedHeadingIndicesRef.current.size === 0) {
        const unresolvedKey = unresolvedIds.join("\0");
        if (lastUnresolvedKeyRef.current !== unresolvedKey) {
          lastUnresolvedKeyRef.current = unresolvedKey;
          onUnresolvedAnnotationsChange?.(noteId, unresolvedIds);
        }
      }

      cleanupHighlights?.();
      cleanupHighlights = applyAnnotationHighlights(
        resolved,
        activeAnnotationId,
        inner,
        viewport
      );
      ownsHighlightsRef.current = true;

      const innerRect = inner.getBoundingClientRect();
      const rawPins = resolved
        .map((item) => {
          const rect = item.range.getBoundingClientRect();
          const top = Math.max(8, Math.round(rect.top - innerRect.top));
          return { annotation: item.annotation, top };
        })
        .sort((a, b) => a.top - b.top);

      let lastTop = -Infinity;
      const spacedPins: MarginPinItem[] = rawPins.map((pin) => {
        const adjustedTop = Math.max(pin.top, lastTop + 28);
        lastTop = adjustedTop;
        return { annotation: pin.annotation, top: adjustedTop };
      });
      setMarginPins((prev) =>
        prev.length === spacedPins.length &&
        prev.every(
          (p, i) =>
            p.annotation.id === spacedPins[i].annotation.id &&
            p.annotation.kind === spacedPins[i].annotation.kind &&
            p.annotation.resolved === spacedPins[i].annotation.resolved &&
            p.top === spacedPins[i].top
        )
          ? prev
          : spacedPins
      );
    };

    const scheduleResolve = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        resolveAndPaint();
      });
    };

    resolveAndPaint();

    const observer = new MutationObserver(scheduleResolve);
    observer.observe(article, { childList: true, subtree: true, characterData: true });
    const resizeObserver = new ResizeObserver(scheduleResolve);
    resizeObserver.observe(article);

    return () => {
      disposed = true;
      observer.disconnect();
      resizeObserver.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
      cleanupHighlights?.();
      if (ownsHighlightsRef.current) {
        clearAnnotationHighlights(inner);
        ownsHighlightsRef.current = false;
      }
    };
  }, [
    active,
    noteId,
    normalizedContent,
    annotations,
    activeAnnotationId,
    foldedHeadingIndices,
    getArticleElement,
    onUnresolvedAnnotationsChange,
  ]);

  // Handle jump to targetAnnotationId
  useEffect(() => {
    const viewport = containerRef.current;
    if (!active || !viewport || !targetAnnotationId) return;

    const targetItem = annotations.find((a) => a.id === targetAnnotationId);
    if (!targetItem) {
      const timeout = setTimeout(() => {
        onTargetReached();
      }, 1500);
      return () => clearTimeout(timeout);
    }

    const timer = setTimeout(() => {
      const resolvedMatch = resolvedAnnotationsRef.current.find(
        (item) => item.annotation.id === targetAnnotationId
      );
      if (resolvedMatch) {
        const rangeRect = resolvedMatch.range.getBoundingClientRect();
        const viewRect = viewport.getBoundingClientRect();
        const nextTop =
          viewport.scrollTop +
          (rangeRect.top - viewRect.top) -
          Math.min(120, viewport.clientHeight * 0.25);
        viewport.scrollTo({
          top: Math.max(0, nextTop),
          behavior: "smooth",
        });
        onAnnotationSelect?.(targetAnnotationId);
        onTargetReached();
        return;
      }

      if (foldedHeadingIndicesRef.current.size > 0) {
        setFoldedHeadingIndices(new Set());
        return;
      }

      // Fallback if source text changed and exact quote could not be anchored
      const fallbackEl = Array.from(viewport.querySelectorAll<HTMLElement>("[data-heading]")).find(
        (h) =>
          targetItem.heading &&
          (h.dataset.heading ?? "").toLowerCase() === targetItem.heading.toLowerCase()
      );
      if (fallbackEl) {
        revealElementIfFolded(fallbackEl);
        fallbackEl.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      onAnnotationSelect?.(targetAnnotationId);
      onTargetReached();
    }, 45);

    return () => clearTimeout(timer);
  }, [
    active,
    targetAnnotationId,
    annotations,
    normalizedContent,
    foldedHeadingIndices,
    onAnnotationSelect,
    onTargetReached,
    revealElementIfFolded,
  ]);

  // Handle jump to targetLine or targetHeading
  useEffect(() => {
    const el = containerRef.current;
    if (!active || !el) return;
    if (targetLine === null && !targetHeading) return;

    const timer = setTimeout(() => {
      let targetEl: HTMLElement | null = null;

      if (targetHeading) {
        const wanted = targetHeading.toLowerCase();
        const wantedSlug = slugifyHeading(targetHeading);
        const headingEls = el.querySelectorAll<HTMLElement>("[data-heading]");
        for (const h of headingEls) {
          const text = h.dataset.heading ?? "";
          if (
            text.toLowerCase() === wanted ||
            (wanted !== "" && slugifyHeading(text) === wanted) ||
            (wantedSlug !== "" && slugifyHeading(text) === wantedSlug)
          ) {
            targetEl = h;
            break;
          }
        }
      }

      if (!targetEl && targetLine !== null) {
        // Find section heading closest to and <= targetLine
        const headingEls = el.querySelectorAll<HTMLElement>("[data-start-line]");
        for (const h of headingEls) {
          const line = Number(h.dataset.startLine || 0);
          if (line <= targetLine) {
            targetEl = h;
          }
        }
      }

      if (targetEl) {
        revealElementIfFolded(targetEl);
        targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
        targetEl.classList.add("section-jump-highlight");
        const highlighted = targetEl;
        setTimeout(() => {
          highlighted.classList.remove("section-jump-highlight");
        }, 1800);
        if (onActiveHeadingChange && highlighted.dataset.heading) {
          lastActiveHeadingRef.current = highlighted.dataset.heading;
          onActiveHeadingChange(highlighted.dataset.heading);
        }
      }
      onTargetReached();
    }, 30);

    return () => clearTimeout(timer);
  }, [active, targetLine, targetHeading, noteId, onTargetReached, revealElementIfFolded]);

  const [linkError, setLinkError] = useState("");
  const openLink = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.type === "auxclick" && event.button !== 1) return;
    const targetEl = event.target as Element;

    if (event.type === "click") {
      const foldTrigger = targetEl.closest?.("button[data-fold-trigger]") as HTMLButtonElement | null;
      if (foldTrigger) {
        event.preventDefault();
        event.stopPropagation();
        const headingEl = foldTrigger.closest<HTMLElement>("[data-heading-level]");
        const article = getArticleElement();
        if (headingEl && article) {
          const blocks = getArticleBlocks(article);
          const block = blocks.find((b) => b.el === headingEl);
          if (block) {
            setFoldedHeadingIndices((prev) => {
              const next = new Set(prev);
              if (next.has(block.index)) next.delete(block.index);
              else next.add(block.index);
              return next;
            });
          }
        }
        return;
      }
    }

    const anchor = targetEl.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!anchor) {
      if (
        event.type === "click" &&
        onAnnotationSelect &&
        !targetEl.closest("button, input, textarea, select, summary, .selection-annotation-bar, .annotation-margin-pin")
      ) {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) {
          const hitId = findAnnotationAtPoint(
            resolvedAnnotationsRef.current,
            event.clientX,
            event.clientY
          );
          if (hitId) {
            onAnnotationSelect(hitId);
          }
        }
      }
      return;
    }
    const rawHref = anchor.getAttribute("href") || "";

    // Smooth-scroll in-document anchor links (#heading-slug)
    if (rawHref.startsWith("#") && rawHref.length > 1) {
      const slug = decodeURIComponent(rawHref.slice(1)).toLowerCase();
      const container = containerRef.current;
      if (container) {
        const headings = container.querySelectorAll<HTMLElement>("[data-heading]");
        for (const h of headings) {
          const text = h.dataset.heading ?? "";
          if (slugifyHeading(text) === slug || text.toLowerCase() === slug) {
            event.preventDefault();
            revealElementIfFolded(h);
            h.scrollIntoView({ behavior: "smooth", block: "start" });
            h.classList.add("section-jump-highlight");
            setTimeout(() => h.classList.remove("section-jump-highlight"), 1800);
            return;
          }
        }
      }
      return;
    }

    const relativeMd = parseRelativeMarkdownLink(rawHref);
    if (relativeMd) {
      event.preventDefault();
      setLinkError("");
      if (onOpenNote) {
        void api
          .resolveRelativeNote(noteId, relativeMd.path)
          .then((resolvedId) => onOpenNote(resolvedId, { heading: relativeMd.heading }))
          .catch((error) => {
            const msg =
              error && typeof error === "object" && "message" in error
                ? String((error as { message: unknown }).message)
                : String(error);
            setLinkError(msg);
          });
      }
      return;
    }

    if (!/^https?:\/\//i.test(anchor.href)) return;
    // Preserve relative Markdown links.
    if (!/^(https?:)?\/\//i.test(rawHref)) return;
    event.preventDefault();
    if (isTauriRuntime()) {
      void api.openExternalUrl(anchor.href).catch(error => setLinkError(String(error?.message ?? error)));
    } else {
      window.open(anchor.href, "_blank", "noopener,noreferrer");
    }
  };

  const handleScroll = active
    ? (e: React.UIEvent<HTMLDivElement>) => {
        onScrollChange(e.currentTarget.scrollTop);
        if (spyFrameRef.current === null) {
          spyFrameRef.current = requestAnimationFrame(() => {
            spyFrameRef.current = null;
            updateScrollSpy();
            updateReadingProgress();
          });
        }
      }
    : undefined;

  return (
    <div
      onClick={openLink}
      onAuxClick={openLink}
      ref={containerRef}
      className="markdown-viewer-scroll"
      tabIndex={-1}
      hidden={!active}
      onScroll={handleScroll}
    >
      {linkError && (
        <div role="alert" className="error-banner">
          リンクを開けませんでした: {linkError}
          <button type="button" onClick={() => setLinkError("")}>閉じる</button>
        </div>
      )}
      <div className="markdown-viewer-inner" ref={innerRef}>
        <MarkdownDocument
          noteId={noteId}
          content={normalizedContent}
          frontmatter={frontmatter}
          sections={sections}
          onOpenImage={handleOpenImage}
        />
        {active && marginPins.length > 0 && (
          <div className="annotation-margin-pins" aria-label="本文内の精読メモ位置">
            {marginPins.map(({ annotation, top }) => {
              const kindLabel = ANNOTATION_KIND_META[annotation.kind]?.label ?? annotation.kind;
              const isPinActive = annotation.id === activeAnnotationId;
              return (
                <button
                  key={annotation.id}
                  type="button"
                  style={{ top }}
                  className={`annotation-margin-pin kind-${annotation.kind} ${
                    annotation.resolved ? "is-resolved" : ""
                  } ${isPinActive ? "active" : ""}`}
                  title={`${kindLabel}: ${annotation.comment || annotation.quote}`}
                  aria-label={`${kindLabel}のメモを表示: ${annotation.quote.slice(0, 24)}`}
                  aria-pressed={isPinActive}
                  onClick={() => onAnnotationSelect?.(annotation.id)}
                >
                  <span className="pin-dot" aria-hidden="true" />
                </button>
              );
            })}
          </div>
        )}
      </div>
      {active && onAnnotationCreate && (
        <SelectionAnnotationBar
          active={active}
          noteId={noteId}
          articleRef={articleRef}
          viewportRef={containerRef}
          onCreate={onAnnotationCreate}
        />
      )}
      {lightboxImage && (
        <ImageLightbox
          src={lightboxImage.src}
          alt={lightboxImage.alt}
          label={lightboxImage.label}
          onClose={handleCloseLightbox}
        />
      )}
    </div>
  );
};

// Scroll position is deliberately outside this memo boundary. Markdown renderers
// have stable identities until the actual document changes, preserving Mermaid,
// syntax highlighting and image component state during scrolling.
const MarkdownDocument = React.memo(function MarkdownDocument({
  noteId, content, frontmatter, sections, onOpenImage,
}: Pick<MarkdownViewerProps, "noteId" | "content" | "frontmatter" | "sections"> & {
  onOpenImage: (image: LightboxImage) => void;
}) {
  const sectionLineLookup = useMemo(() => {
    const exact = new Map<string, number>();
    const byText = new Map<string, number>();
    for (const s of sections) {
      const key = s.heading.trim().toLowerCase();
      const levelKey = `${s.heading_level}:${key}`;
      if (!exact.has(levelKey)) exact.set(levelKey, s.start_line);
      if (s.heading_level === 0 && !byText.has(key)) byText.set(key, s.start_line);
    }
    return { exact, byText };
  }, [sections]);

  const components = useMemo<Components>(() => {
    const findSectionStartLine = (headingText: string, level: number): number => {
      const key = headingText.trim().toLowerCase();
      return (
        sectionLineLookup.exact.get(`${level}:${key}`) ??
        sectionLineLookup.byText.get(key) ??
        1
      );
    };

    const renderHeading =
      (level: 1 | 2 | 3 | 4 | 5 | 6) =>
      ({ children }: { children?: React.ReactNode }) => {
        const text = extractPlainText(children);
        const startLine = findSectionStartLine(text, level);
        const Tag = `h${level}` as keyof JSX.IntrinsicElements;
        return (
          <Tag
            data-heading={text}
            data-start-line={startLine}
            data-heading-level={level}
            className="md-heading-anchor"
          >
            <button
              type="button"
              className="heading-fold-btn"
              data-fold-trigger="true"
              aria-expanded="true"
              aria-label={`「${text}」セクションを折りたたむ`}
              title="セクションを折りたたむ / 展開"
            >
              <ChevronDown size={14} aria-hidden="true" />
            </button>
            <span className="heading-text">{children}</span>
            <span className="heading-line-pill">L{startLine}</span>
          </Tag>
        );
      };

    return {
      h1: renderHeading(1),
      h2: renderHeading(2),
      h3: renderHeading(3),
      h4: renderHeading(4),
      h5: renderHeading(5),
      h6: renderHeading(6),
      table: ({ children }) => (
        <div
          className="md-table-scroll"
          tabIndex={0}
          role="region"
          aria-label="表"
        >
          <table>{children}</table>
        </div>
      ),
      a: ({ node: _node, children, ...props }) => (
        <a {...props}>
          <InsideLinkContext.Provider value={true}>{children}</InsideLinkContext.Provider>
        </a>
      ),
      img: ({ src, alt }) => (
        <SafeMarkdownImage noteId={noteId} src={src} alt={alt} onOpenImage={onOpenImage} />
      ),
      pre: ({ children }) => <>{children}</>,
      code: ({ className, children, node, ...props }) => {
        const classes = (className || "").split(/\s+/).filter(Boolean);
        const isMathInline = classes.includes("math-inline");
        const isMathDisplay = classes.includes("math-display");
        const isLanguageMath = classes.includes("language-math");
        if (isMathInline || isMathDisplay || isLanguageMath) {
          const rawMath = String(children).replace(/\n$/, "");
          const displayMode = isMathDisplay || (isLanguageMath && !isMathInline);
          return <KatexMath latex={rawMath} displayMode={displayMode} />;
        }

        const match = /language-([\w+#-]+)/.exec(className || "");
        const rawCode = String(children).replace(/\n$/, "");
        const isBlock =
          Boolean(match) ||
          rawCode.includes("\n") ||
          Boolean(
            node?.position &&
              node.position.start.line !== node.position.end.line
          );

        if (!isBlock) {
          return (
            <code className="inline-code" {...props}>
              {children}
            </code>
          );
        }

        const lang = match ? match[1].toLowerCase() : "text";
        if (lang === "mermaid") {
          return <MermaidBlock chart={rawCode} />;
        }

        return <ShikiCodeBlock code={rawCode} language={lang} />;
      },
    };
  }, [noteId, sectionLineLookup, onOpenImage]);

  const frontmatterEntries = useMemo(
    () => Object.entries(frontmatter || {}),
    [frontmatter]
  );

  return (
    <article className="markdown-article">
      {frontmatterEntries.length > 0 && (
        <details className="frontmatter-card" open>
          <summary className="frontmatter-card-title">
            <ChevronDown size={13} className="frontmatter-chevron" aria-hidden="true" />
            <span>YAML Frontmatter Metadata</span>
            <span className="frontmatter-count">{frontmatterEntries.length}</span>
          </summary>
          <div className="frontmatter-grid">
            {frontmatterEntries.map(([k, v]) => (
              <div key={k} className="frontmatter-row">
                <span className="frontmatter-key">{k}</span>
                <span className="frontmatter-val">
                  {Array.isArray(v)
                    ? v.map((item, i) => (
                        <span key={i} className="fm-pill">
                          {String(item)}
                        </span>
                      ))
                    : String(v)}
                </span>
              </div>
            ))}
          </div>
        </details>
      )}

      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={components}
        urlTransform={markdownUrlTransform}
      >
        {content}
      </ReactMarkdown>
    </article>
  );
});

function extractPlainText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractPlainText).join("");
  }
  if (React.isValidElement(node) && node.props) {
    const props = node.props as { latex?: unknown; children?: React.ReactNode };
    if (typeof props.latex === "string") {
      return props.latex;
    }
    return extractPlainText(props.children);
  }
  return "";
}
