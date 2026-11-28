export function findTextMatches(text: string, query: string, matchCase: boolean) {
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!literal) return [];
  return Array.from(text.matchAll(new RegExp(literal, matchCase ? "gu" : "giu")), match => ({
    from: match.index,
    to: match.index + match[0].length,
  }));
}

const blockSelector = "address, blockquote, dd, div, dl, dt, figcaption, h1, h2, h3, h4, h5, h6, li, p, pre, td, th";

export function findPreviewMatches(article: HTMLElement, query: string, matchCase: boolean) {
  if (!query) return [];
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node instanceof Element) {
        if (node.matches("button, script, style, [hidden], .katex-mathml, .heading-line-pill")) {
          return NodeFilter.FILTER_REJECT;
        }
        return node.matches("br") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const ranges: Range[] = [];
  let pieces: { node: Text; offset: number }[] = [];
  let text = "";
  let block: Element | null = null;

  const flush = () => {
    let pieceIndex = 0;
    for (const match of findTextMatches(text, query, matchCase)) {
      while (pieces[pieceIndex + 1]?.offset <= match.from) pieceIndex++;
      const start = pieces[pieceIndex];
      while (pieces[pieceIndex + 1]?.offset < match.to) pieceIndex++;
      const end = pieces[pieceIndex];
      const range = document.createRange();
      range.setStart(start.node, match.from - start.offset);
      range.setEnd(end.node, match.to - end.offset);
      ranges.push(range);
    }
    pieces = [];
    text = "";
  };

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) {
      flush();
      continue;
    }
    if (!node.data) continue;
    const nextBlock = node.parentElement?.closest(blockSelector) ?? null;
    if (nextBlock !== block) flush();
    block = nextBlock;
    pieces.push({ node, offset: text.length });
    text += node.data;
  }
  flush();
  return ranges;
}
