export interface RelativeMarkdownLink {
  path: string;
  heading: string | null;
}

const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const MARKDOWN_EXT_RE = /\.(md|markdown)$/i;

/** Parse a relative Markdown href (`./a.md#sec`), returning null for anchors, URLs, and non-Markdown paths. */
export function parseRelativeMarkdownLink(rawHref: string): RelativeMarkdownLink | null {
  const trimmed = rawHref.trim();
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("//") ||
    URI_SCHEME_RE.test(trimmed)
  ) {
    return null;
  }

  const hashIdx = trimmed.indexOf("#");
  const beforeHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const rawFragment = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : "";

  const queryIdx = beforeHash.indexOf("?");
  const pathPart = (queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash).trim();

  if (!MARKDOWN_EXT_RE.test(pathPart)) {
    return null;
  }

  let decodedFragment = rawFragment;
  if (rawFragment) {
    try {
      decodedFragment = decodeURIComponent(rawFragment);
    } catch {
      decodedFragment = rawFragment;
    }
  }

  const heading = decodedFragment.trim() || null;
  return { path: pathPart, heading };
}
