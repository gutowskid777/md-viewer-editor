# Inkstone: .md File Viewer & Editor for Mac

A clean way to view and edit .md files. Double-click one and you see the formatted page, not the symbols. Click any part and its Markdown shows up right there so you can change it. Click away and it is a page again.

![A .md file open in Inkstone, with a title, section headings and a checklist](docs/screenshot.png)

- **One view.** No split screen with code on the left and a preview on the right.
- **It never reformats your file.** Open a file and save it without a change, and it is identical down to the byte.
- **Good with AI agents.** If Claude Code or anything else edits the file while it is open, the page updates itself. If you have unsaved edits too, it asks which version to keep.
- **Small and private.** No account, no tracking. The only thing it loads from the internet is an image, when your file links to one.

It also draws tables, checkboxes you can tick, colored code, math and Mermaid diagrams, in light or dark.

## Install

1. Download `Inkstone.zip` from [Releases](../../releases) and unzip it.
2. Drag **Inkstone.app** into Applications.
3. The app is not notarized by Apple, so macOS blocks it the first time. Run this once in Terminal:
   ```
   xattr -dr com.apple.quarantine /Applications/Inkstone.app
   ```
4. Open it.

Works on Apple silicon and Intel, macOS 12 or later. Tested on an Apple silicon Mac.

**To open every .md file with it:** click any .md file in Finder, press Cmd+I, choose Inkstone under "Open with", then "Change All".

## Using it

Open a file with Cmd+O, or drag one onto the window. Each file is a tab, and your tabs come back the next time you open the app. JSON files open too, read only, with folding.

| Do this | Press |
| --- | --- |
| See the raw Markdown | Cmd+/ |
| New tab, close tab | Cmd+T, Cmd+W |
| Next tab, previous tab | Cmd+Shift+], Cmd+Shift+[ |
| Folder and outline sidebar | Cmd+\ |
| Open a folder, then find a file by name | Cmd+Shift+O, then Cmd+P |
| Bold, italic, link | Cmd+B, Cmd+I, Cmd+K |
| Headings 1 to 6, back to plain text | Cmd+1 to Cmd+6, Cmd+0 |
| Bullets, numbers, checkboxes, quote | Cmd+Opt+U, Cmd+Opt+O, Cmd+Opt+X, Cmd+Opt+Q |
| Table, code block, math block | Cmd+Opt+T, Cmd+Opt+C, Cmd+Opt+B |
| Find, replace | Cmd+F, Cmd+Opt+F |
| Focus mode (fades everything but this paragraph) | F8 |
| Typewriter mode (keeps your line in the middle) | F9 |
| Bigger, smaller text | Cmd+=, Cmd+- |

Cmd+click a link to open it. Paste an image and it is saved in an `assets` folder next to your file. Math inside a sentence (`$x^2$`) is off by default so dollar amounts stay dollar amounts. The View menu turns it on.

## Build it yourself

Needs [Node](https://nodejs.org) 20.19 or later, [Rust](https://rustup.rs), and the Xcode command-line tools (`xcode-select --install`).

```
git clone https://github.com/gutowskid777/md-viewer-editor.git
cd md-viewer-editor
npm install
npm run app
```

The app lands in `src-tauri/target/release/bundle/macos/`. `npm test` runs the tests (needs Google Chrome). To check that your own files survive a save untouched, run `MD_DIR=~/notes npm test`. It only reads them.

| File | Job |
| --- | --- |
| `src/editor/live.ts` | Hides the symbols and draws the page, except where your cursor is |
| `src/editor/widgets.ts` | Tables, checkboxes, images, math, diagrams |
| `src/main.ts` | Tabs, opening, saving, shortcuts |
| `src-tauri/src/lib.rs` | The Mac side: reading and writing files, windows, menus |

## Credits

Inspired by [Typora](https://typora.io), and not connected to it. Built on [CodeMirror](https://codemirror.net), [Tauri](https://tauri.app), [KaTeX](https://katex.org) and [Mermaid](https://mermaid.js.org).

MIT license.
