import katex from "katex";

export interface LruCache<V> {
  get(key: string): V | undefined;
  set(key: string, value: V): void;
  has(key: string): boolean;
  delete(key: string): boolean;
  clear(): void;
  size(): number;
}

// Bounded LRU helper (Map preserves insertion order; refresh on hit, evict oldest)
export function createLruCache<V>(maxSize: number): LruCache<V> {
  const map = new Map<string, V>();
  return {
    get(key: string): V | undefined {
      const value = map.get(key);
      if (value !== undefined) {
        map.delete(key);
        map.set(key, value);
      }
      return value;
    },
    set(key: string, value: V) {
      if (map.has(key)) map.delete(key);
      map.set(key, value);
      if (map.size > maxSize) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
    },
    has(key: string): boolean {
      return map.has(key);
    },
    delete(key: string): boolean {
      return map.delete(key);
    },
    clear() {
      map.clear();
    },
    size(): number {
      return map.size;
    },
  };
}

export const KATEX_CACHE_MAX_SIZE = 2000;

export type KatexRenderResult =
  | { wrapperKind: "inline" | "display"; innerHtml: string }
  | { wrapperKind: "error"; errorTitle: string };

const PREFIX_INLINE = '<span class="katex">';
const PREFIX_DISPLAY = '<span class="katex-display">';
const SUFFIX = "</span>";

const katexCache = createLruCache<KatexRenderResult>(KATEX_CACHE_MAX_SIZE);
let cacheHits = 0;
let cacheMisses = 0;

function extractKatexErrorTitle(latex: string, displayMode: boolean): string {
  try {
    katex.renderToString(latex, {
      displayMode,
      throwOnError: true,
      strict: false,
      output: "html",
    });
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return "KaTeX parse error";
}

export function renderKatexToHtml(latex: string, displayMode: boolean): KatexRenderResult {
  const key = `${displayMode ? "D" : "I"}\u0000${latex}`;
  const cached = katexCache.get(key);
  if (cached !== undefined) {
    cacheHits++;
    return cached;
  }
  cacheMisses++;

  let result: KatexRenderResult;
  try {
    const raw = katex.renderToString(latex, {
      displayMode,
      throwOnError: false,
      strict: false,
      output: "html",
    });
    if (displayMode && raw.startsWith(PREFIX_DISPLAY) && raw.endsWith(SUFFIX)) {
      result = {
        wrapperKind: "display",
        innerHtml: raw.slice(PREFIX_DISPLAY.length, -SUFFIX.length),
      };
    } else if (!displayMode && raw.startsWith(PREFIX_INLINE) && raw.endsWith(SUFFIX)) {
      result = {
        wrapperKind: "inline",
        innerHtml: raw.slice(PREFIX_INLINE.length, -SUFFIX.length),
      };
    } else {
      result = {
        wrapperKind: "error",
        errorTitle: extractKatexErrorTitle(latex, displayMode),
      };
    }
  } catch (err) {
    result = {
      wrapperKind: "error",
      errorTitle: err instanceof Error ? err.message : String(err),
    };
  }

  katexCache.set(key, result);
  return result;
}

export function getKatexCacheStats(): {
  size: number;
  maxSize: number;
  hits: number;
  misses: number;
} {
  return {
    size: katexCache.size(),
    maxSize: KATEX_CACHE_MAX_SIZE,
    hits: cacheHits,
    misses: cacheMisses,
  };
}

export function clearKatexCache(): void {
  katexCache.clear();
  cacheHits = 0;
  cacheMisses = 0;
}

export function hasMathSyntax(markdown: string): boolean {
  return (
    markdown.includes("$") ||
    markdown.includes("\\(") ||
    markdown.includes("\\[") ||
    markdown.includes("```math") ||
    markdown.includes("~~~math")
  );
}

const KATEX_PRELOAD_FONT_SPECS = [
  "400 1em KaTeX_Main",
  "700 1em KaTeX_Main",
  "italic 400 1em KaTeX_Main",
  "italic 400 1em KaTeX_Math",
  "italic 700 1em KaTeX_Math",
  "400 1em KaTeX_AMS",
  "400 1em KaTeX_Size1",
  "400 1em KaTeX_Size2",
  "400 1em KaTeX_Size3",
  "400 1em KaTeX_Size4",
  "400 1em KaTeX_Caligraphic",
  "400 1em KaTeX_SansSerif",
  "400 1em KaTeX_Typewriter",
];

let fontsPreloadPromise: Promise<void> | null = null;

export function preloadKatexFonts(): Promise<void> {
  if (typeof document === "undefined" || !("fonts" in document) || typeof document.fonts?.load !== "function") {
    return Promise.resolve();
  }
  if (!fontsPreloadPromise) {
    const fontSet = document.fonts;
    fontsPreloadPromise = Promise.allSettled(
      KATEX_PRELOAD_FONT_SPECS.map((spec) => fontSet.load(spec))
    ).then(() => undefined);
  }
  return fontsPreloadPromise;
}
