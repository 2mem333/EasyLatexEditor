# Easy LaTeX Editor

A simple LaTeX editor that runs on your own computer. Write on the left, see the PDF on the right, and ask Claude for help without leaving the window.

It opens the folder your paper is already in, compiles with your own LaTeX installation, and needs no Docker, WSL or `npm install`. Inside the app you will see its short name, **Dizgi** (Turkish for "typesetting").

![Editor with files, code, PDF preview and a Claude suggestion](docs/editor-light.png)

## Features

- **Live PDF preview.** Compiles when you stop typing or press `Ctrl+S`. The PDF has clickable links and selectable text, and you can pinch to zoom.
- **Code and PDF stay in sync.** Jump from the cursor to its place in the PDF, or from the PDF back to the code.
- **Claude assistant.** Ask for an edit or ask a question about your paper. Every change is shown as a before/after card, and nothing is written until you press **Apply**. You can undo it afterwards.
- **Search and replace** in the open file, with search across all files of the project.
- **Clean project folder.** `.aux`, `.log` and other build files are kept outside your paper's folder.
- **Light and dark theme, English and Turkish interface.**

![Dark theme, showing the cursor's place in the PDF](docs/editor-dark.png)

## Installation

### 1. Install what it needs

- [Node.js](https://nodejs.org) 20 or newer
- A LaTeX distribution: [MiKTeX](https://miktex.org/download) or [TeX Live](https://tug.org/texlive/)
- A recent version of Chrome, Edge or another Chromium-based browser

### 2. Get the code

```bash
git clone https://github.com/2mem333/EasyLatexEditor.git
```

Or press **Code > Download ZIP** on this page and extract it.

### 3. Start it

- **Windows:** double-click `Dizgi.bat`.
- **Linux:** run `node server.js` in the project folder.

The editor opens at `http://localhost:4317`. Choose **Open folder** and pick your paper's folder. Keep the terminal window open while you work, and close it to quit.

The interface starts in Turkish. To switch, open **Ayarlar** (Settings) and choose **English** under **Dil** (Language).

> With MiKTeX, the first compile can take longer because missing packages are downloaded once.

### 4. Connect Claude (optional)

The editor works without Claude. To use the assistant, choose one of these in **Settings**:

- **Claude Code:** install [Claude Code](https://code.claude.com/docs/en/overview), run `claude` once and sign in. It uses your Claude plan.
- **API key:** paste an [Anthropic API key](https://platform.claude.com). It is billed separately, by usage.

## Privacy

- The editor only listens on your own computer (`127.0.0.1`).
- Your files stay in their folder. When you use the assistant, your message and the parts of the project Claude reads are sent to Anthropic.
- Settings are stored outside this repository, in `%LOCALAPPDATA%\Dizgi` on Windows and `~/.dizgi` on Linux. An API key is saved there as plain text, so do not share that folder.

## Development

The server has no dependencies. You only need npm to change the code editor bundle:

```bash
npm install
npm run build
```

| Path | What it does |
|---|---|
| `server.js`, `lib/` | Local server, compiling, PDF sync and the Claude connection |
| `web/` | The interface |
| `src/editor.mjs` | Source of the bundled code editor (`web/lib/editor.js`) |

It has been used on Windows with MiKTeX and tested on Linux with TeX Live. macOS has not been tested.

Built with [CodeMirror](https://codemirror.net) (MIT), [PDF.js](https://mozilla.github.io/pdf.js/) (Apache 2.0) and the [Inter](https://rsms.me/inter/) font (OFL). Inspired by [LaTeXy](https://github.com/hemanth/latexy).

---

Made by **Melih Efe Sevinç**, written with Claude AI.
