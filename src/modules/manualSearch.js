// Keep source offsets so a single match can cross inline formatting, but not
// paragraph or table cell boundaries. Visit each text node exactly once.
function indexBlocks(article) {
  const blocks = [];
  let block;
  let section = "";
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE || node.localName === "math") {
      if (!block) {
        block = { section, text: "", parts: [] };
        blocks.push(block);
      }
      const start = block.text.length;
      block.text += node.textContent;
      block.parts.push({ node, start, end: block.text.length });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.localName === "br") {
      if (block) block.text += " ";
      return;
    }
    const inline = node.matches("a, code, em, span, strong");
    if (!inline) block = null;
    for (const child of node.childNodes) visit(child);
    if (block && node.matches("h1, h2, h3, h4, h5")) {
      section = block.text.trim().replace(/\s+/g, " ");
      block.section = section;
    }
    if (!inline) block = null;
  }
  visit(article);
  return blocks;
}

export function createManualSearch(article) {
  const blocks = indexBlocks(article);
  const matches = [];
  const restore = [];

  function clear() {
    for (const undo of restore) undo();
    restore.length = 0;
  }

  function find(query) {
    clear();
    matches.length = 0;
    const term = query?.trim();
    if (!term) return 0;
    const literal = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(literal.replace(/\s+/g, "\\s+"), "giu");
    for (const block of blocks) {
      for (const match of block.text.matchAll(pattern)) {
        const start = match.index;
        matches.push({ block, start, end: start + match[0].length });
      }
    }
    return matches.length;
  }

  // Read from the index so previews never disturb the active highlight.
  function preview(index) {
    const match = matches[index];
    if (!match) return null;
    const { block, start, end } = match;
    const { text, section } = block;
    let from = Math.max(0, start - 40);
    let to = end + 60;
    // Don't split a two-unit character such as a mathematical symbol.
    if (text.codePointAt(from - 1) > 0xffff) from--;
    if (text.codePointAt(to - 1) > 0xffff) to++;
    // Trim partially visible words without dropping long, unbroken identifiers.
    let before = text.slice(from, start);
    let after = text.slice(end, to);
    if (from && /\S/.test(text[from - 1]))
      before = before.replace(/^\S{1,16}\s+/u, "");
    if (to < text.length && /\S/.test(text[to]))
      after = after.replace(/\s+\S{1,16}$/u, "");
    return {
      section,
      before: (from > 0 ? "…" : "") + before.trimStart().replace(/\s+/g, " "),
      match: text.slice(start, end).replace(/\s+/g, " "),
      after:
        after.trimEnd().replace(/\s+/g, " ") + (to < text.length ? "…" : ""),
    };
  }

  function show(index) {
    clear();
    const match = matches[index];
    if (!match) return null;
    let first = null;
    for (const { node, start, end } of match.block.parts) {
      if (start >= match.end) break;
      if (end <= match.start || end === start) continue;
      const mark = node.ownerDocument.createElement("mark");
      mark.className = "manual-match";
      first ??= mark;
      if (node.localName === "math") {
        // HTML inside a formula changes its layout. Highlight it as a unit.
        node.replaceWith(mark);
        mark.append(node);
        restore.push(() => mark.replaceWith(node));
      } else {
        const text = node.data;
        const from = Math.max(0, match.start - start);
        const to = Math.min(end, match.end) - start;
        const tail = node.splitText(to);
        node.data = text.slice(0, from);
        mark.textContent = text.slice(from, to);
        node.after(mark);
        restore.push(() => {
          node.data = text;
          mark.remove();
          tail.remove();
        });
      }
    }
    return first;
  }

  return { find, preview, show };
}
