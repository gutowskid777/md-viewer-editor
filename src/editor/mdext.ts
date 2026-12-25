// Small parser extensions on top of GitHub-flavored Markdown: YAML front matter, $$ math
// blocks, and (opt-in, because dollar amounts are common) inline $math$.
import type { MarkdownConfig, BlockContext, Line, InlineContext } from "@lezer/markdown";
import { tags } from "@lezer/highlight";

const DOLLAR = 36;

export const frontMatter: MarkdownConfig = {
  defineNodes: [{ name: "FrontMatter", block: true }, { name: "FrontMatterMark" }],
  parseBlock: [
    {
      name: "FrontMatter",
      before: "HorizontalRule",
      parse(cx: BlockContext, line: Line) {
        if (cx.lineStart !== 0 || line.text !== "---") return false;
        // Only treat it as front matter when the next line looks like YAML ("key: value").
        if (!/^[\w"'-][^:\n]*:(\s|$)/.test(cx.peekLine())) return false;
        const start = 0;
        const marks = [cx.elt("FrontMatterMark", 0, 3)];
        while (cx.nextLine()) {
          if (line.text === "---" || line.text === "...") {
            const end = cx.lineStart + line.text.length;
            marks.push(cx.elt("FrontMatterMark", cx.lineStart, end));
            cx.nextLine();
            cx.addElement(cx.elt("FrontMatter", start, end, marks));
            return true;
          }
        }
        cx.addElement(cx.elt("FrontMatter", start, cx.prevLineEnd(), marks));
        return true;
      },
    },
  ],
};

export const blockMath: MarkdownConfig = {
  defineNodes: [{ name: "BlockMath", block: true }, { name: "BlockMathMark", style: tags.processingInstruction }],
  parseBlock: [
    {
      name: "BlockMath",
      before: "FencedCode",
      parse(cx: BlockContext, line: Line) {
        const rest = line.text.slice(line.pos);
        if (!rest.startsWith("$$")) return false;
        const start = cx.lineStart + line.pos;
        const trimmed = rest.trimEnd();
        // One-line form: $$ x^2 $$
        if (trimmed.length > 4 && trimmed.endsWith("$$")) {
          const end = cx.lineStart + line.pos + trimmed.length;
          cx.nextLine();
          cx.addElement(
            cx.elt("BlockMath", start, end, [cx.elt("BlockMathMark", start, start + 2), cx.elt("BlockMathMark", end - 2, end)]),
          );
          return true;
        }
        if (trimmed !== "$$") return false;
        const marks = [cx.elt("BlockMathMark", start, start + 2)];
        while (cx.nextLine()) {
          const t = line.text.slice(line.pos).trimEnd();
          if (t === "$$") {
            const s = cx.lineStart + line.pos;
            marks.push(cx.elt("BlockMathMark", s, s + 2));
            cx.nextLine();
            cx.addElement(cx.elt("BlockMath", start, s + 2, marks));
            return true;
          }
        }
        cx.addElement(cx.elt("BlockMath", start, cx.prevLineEnd(), marks));
        return true;
      },
      endLeaf(_cx, line) {
        return line.text.slice(line.pos).trimEnd() === "$$";
      },
    },
  ],
};

function isDigit(c: number) {
  return c >= 48 && c <= 57;
}

// Pandoc's rule: opening $ followed by non-space, closing $ preceded by non-space and not
// followed by a digit. That keeps "$5 to $10" as plain text.
export const inlineMath: MarkdownConfig = {
  defineNodes: [{ name: "InlineMath" }, { name: "InlineMathMark", style: tags.processingInstruction }],
  parseInline: [
    {
      name: "InlineMath",
      before: "Escape",
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== DOLLAR || cx.char(pos + 1) === DOLLAR) return -1;
        const first = cx.char(pos + 1);
        if (first === 32 || first === 9 || first === -1 || pos + 1 >= cx.end) return -1;
        for (let i = pos + 1; i < cx.end; i++) {
          const c = cx.char(i);
          if (c === 92) { i++; continue; }
          if (c === DOLLAR) {
            const before = cx.char(i - 1);
            if (before === 32 || before === 9) return -1;
            if (isDigit(cx.char(i + 1))) return -1;
            return cx.addElement(
              cx.elt("InlineMath", pos, i + 1, [cx.elt("InlineMathMark", pos, pos + 1), cx.elt("InlineMathMark", i, i + 1)]),
            );
          }
        }
        return -1;
      },
    },
  ],
};
