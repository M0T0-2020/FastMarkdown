interface HastText {
  type: "text";
  value: string;
}

interface HastElement {
  type: "element";
  tagName: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

interface HastRoot {
  type: "root";
  children?: HastNode[];
}

type HastNode = HastRoot | HastElement | HastText | { type: string; children?: HastNode[] };

const MIXED_CONTENT_CONTAINERS = new Set([
  "li",
  "p",
  "blockquote",
  "dd",
  "dt",
  "td",
  "th",
  "details",
  "div",
  "section",
  "article",
  "figcaption",
  "a",
]);

const BLOCK_CHILD_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "details",
  "div",
  "dl",
  "fieldset",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "img",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "ul",
]);

function getClassList(properties?: Record<string, unknown>): string[] {
  const raw = properties?.className;
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === "string");
  }
  if (typeof raw === "string") {
    return raw.split(/\s+/).filter(Boolean);
  }
  return [];
}

function isBlockLikeElement(node: HastNode): boolean {
  if (node.type !== "element") return false;
  const el = node as HastElement;
  if (BLOCK_CHILD_TAGS.has(el.tagName)) return true;
  if (el.tagName === "code") {
    const classes = getClassList(el.properties);
    const isMathDisplay = classes.includes("math-display");
    const isLanguageMath = classes.includes("language-math");
    const isMathInline = classes.includes("math-inline");
    if (isMathDisplay || (isLanguageMath && !isMathInline)) {
      return true;
    }
  }
  return false;
}

function shouldWrapTextNode(value: string): boolean {
  if (value.length === 0) return false;
  if (value.includes("\n") && value.trim() === "") return false;
  return true;
}

function visitNode(node: HastNode): void {
  if (!("children" in node) || !Array.isArray(node.children) || node.children.length === 0) {
    return;
  }

  for (const child of node.children) {
    visitNode(child);
  }

  if (node.type !== "element") return;
  const el = node as HastElement;
  if (!MIXED_CONTENT_CONTAINERS.has(el.tagName)) return;
  if (el.tagName !== "li" && !el.children!.some(isBlockLikeElement)) return;

  el.children = el.children!.map((child) => {
    if (child.type === "text" && shouldWrapTextNode((child as HastText).value)) {
      return {
        type: "element",
        tagName: "span",
        properties: { className: ["md-text-run"] },
        children: [child as HastText],
      };
    }
    return child;
  });
}

/**
 * Wrap bare text nodes inside list items and mixed block+inline containers in an
 * inline `<span class="md-text-run">` so WebKit's CSS Custom Highlight API
 * (`::highlight()`) never skips text runs inside anonymous block boxes.
 */
export function rehypeWrapMixedInlineText() {
  return function transform(tree: HastNode): void {
    visitNode(tree);
  };
}
