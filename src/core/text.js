// Lossless text handling. The editor holds the file's exact characters; these two helpers
// deal with the only things a text editor could otherwise change: a byte-order mark and the
// line-break style. Plain JS so the Node tests use the very same code as the app.

/**
 * Split raw file text into what the editor shows plus what it must remember.
 * @param {string} raw
 * @returns {{ body: string, bom: boolean, sep: "\n" | "\r\n" }}
 */
export function prepareText(raw) {
  const bom = raw.charCodeAt(0) === 0xfeff;
  const body = bom ? raw.slice(1) : raw;
  let crlf = 0;
  let lf = 0;
  for (let i = 0; i < body.length; i++) {
    if (body.charCodeAt(i) === 10) {
      lf++;
      if (i > 0 && body.charCodeAt(i - 1) === 13) crlf++;
    }
  }
  // Only use CRLF when every line break is CRLF. Anything else (LF or mixed) keeps "\n" as the
  // separator, and any stray "\r" simply stays in the text as a character, so nothing is lost.
  const sep = crlf > 0 && crlf === lf ? "\r\n" : "\n";
  return { body, bom, sep };
}

/**
 * Turn the editor's text back into the file's text.
 * @param {string} docText  the editor document, joined with its own line separator
 * @param {{ bom: boolean }} meta
 */
export function serialize(docText, meta) {
  return (meta.bom ? "﻿" : "") + docText;
}

/** Words, characters, and minutes to read, ignoring Markdown punctuation. */
export function countWords(text) {
  const stripped = text
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\]\([^)]*\)/g, " ")
    .replace(/[#>*_`~|\[\]()!=-]+/g, " ");
  const words = (stripped.match(/[\p{L}\p{N}][\p{L}\p{N}'’.,:@/$%&+-]*/gu) || []).length;
  const chars = text.replace(/\s/g, "").length;
  return { words, chars, minutes: Math.max(1, Math.round(words / 230)) };
}
