<div align="center">

# Literature Reader MCP

**A local-first academic library & MCP server for deep textbook and paper study**

Organize PDFs, EPUBs, and Zotero collections in a clean editorial reader, and grant AI coding assistants scoped, formula-intact access to curated booklists—with strict source separation and browser approval for every library change.

[Key Highlights](#key-highlights) · [UI Preview](#ui-preview) · [Quick Start](#quick-start) · [MCP Permissions & Clients](#mcp-permissions--clients) · [中文说明](./README.md)

</div>

![Library Shelf and Multi-Branch Folders](./docs/screenshots/01-library.png)

---

## Key Highlights

- **Booklist-Scoped Context Isolation**
  Manage your entire library in one place while issuing scoped Bearer keys per course or research topic. AI agents only see the curated textbooks and papers for the active project; scope edits apply immediately without rotating tokens, with one-click setup for `Antigravity`, `Claude Code`, `Codex`, and `pi`.

- **Structure- & Formula-Intact Reading**
  Powered by MinerU and native EPUB parsing to preserve outlines, mathematical typesetting, and figures. Passage search automatically includes adjacent equations, and agents can inspect full sections and inline book figures instead of relying on fragmented vector chunks.

- **Strict Evidence Separation & Human Approval**
  AI summaries and study notes are tracked separately from primary source text and marked stale automatically if a document is re-parsed. Any folder organization, booklist change, or note write creates a pending proposal that only executes after you review and approve it in the browser.

- **Focused Academic Reader Workspace**
  Supports multi-branch subject trees and incremental Zotero sync, eye-care reading tones (White / Warm Paper / Dark), `KaTeX` formula rendering with lossless raw LaTeX copy, `Ctrl / Cmd + K` full-text search across books and notes, and low-bandwidth page streaming for tablets and remote sessions.

---

## UI Preview

![Warm-Paper Structured Reader, Outline, and Inline Figure](./docs/screenshots/02-reader.png)

*Chapter outline navigation, warm-paper reading mode, KaTeX formulas, and inline figures—copying always preserves raw LaTeX*

| Scoped Keys & Booklist Isolation | Human-in-the-Loop Proposal Queue |
| :---: | :---: |
| ![Scoped Keys and Dynamic Folder Grants](./docs/screenshots/03-scoped-access.png) | ![Browser Approval Queue for AI Proposals](./docs/screenshots/04-approvals.png) |
| *Scope AI visibility by booklist and separate direct vs. approval-gated tools* | *Review every folder, booklist, and Markdown note change before execution* |

---

## Quick Start

Requires **Node.js 24+** and **pnpm** (plus optional `poppler` for PDF cover thumbnails and streaming page previews).

```bash
pnpm install
pnpm build
pnpm start
```

Open <http://127.0.0.1:3210> (listens on `127.0.0.1` by default; library data lives outside the repo at `~/.local/share/literature-reader`):

1. **Import**: Add your MinerU token in Settings (not needed for EPUBs) and drop PDFs/EPUBs, or sync incrementally from Zotero.
2. **Curate Booklists**: Organize books across subject folders and group active reading materials into topic booklists.
3. **Connect an Agent**: Create a scoped key on the Keys page and click **Configure Client** to write directly to your project workspace.

---

## MCP Permissions & Clients

MCP endpoint: `http://127.0.0.1:3210/mcp` (Streamable HTTP with `Authorization: Bearer <token>`).

| Permission Group | Capabilities | Execution |
| --- | --- | --- |
| **Read** | List booklists & documents, read outlines & summaries, search text with adjacent equations, read passages, inspect inline figures & attachments | Immediate |
| **Export** | Export ordered Markdown, fetch image assets, or bundle self-contained ZIP archives | Immediate |
| **Metadata & Summary** | Edit display title/authors and save AI-attributed document summaries | Immediate |
| **Organize & Notes** | Propose folder updates, empty-folder cleanup, booklist edits, and Markdown study notes | **Proposal only — requires browser approval** |

### Client Setup Paths

| Client | Workspace Path | Global Path |
| --- | --- | --- |
| **Antigravity** | `.agents/plugins/literature-reader/` (3-file hot-reload plugin) | Workspace only |
| **Claude Code** | `.mcp.json` | `~/.claude.json` |
| **Codex** | `.codex/config.toml` | `~/.codex/config.toml` |
| **pi** | `.pi/mcp.json` | `~/.pi/agent/mcp.json` |

---

<details>
<summary>CLI Launcher, Zotero Sync, Development & Migration</summary>

- **Local CLI Launcher (Linux / macOS)**: Run `node scripts/install-launcher.mjs` to install `literature-mcp`; supports `--port`, `--data-dir`, and `LITERATURE_READER_PORT`, `LITERATURE_READER_DATA_DIR`, `LITERATURE_READER_ALLOWED_HOSTS`.
- **Incremental Zotero Sync**: Read-only mirroring of collections and local attachments from a running local Zotero MCP plugin (port and storage path configurable in Settings).
- **Installable PWA**: Install from the browser address bar for standalone desktop use with local caching.
- **Development & Tests**: `pnpm typecheck`, `pnpm test`, `pnpm build`; `pnpm dev` + `pnpm dev:ui` for hot reload; `node --import tsx scripts/generate-showcase.ts` to regenerate synthetic UI screenshots.
- **Legacy DSH Migration**: Run `node --import tsx src/migrate-dsh.ts --dry-run` before migrating an existing DSH Study Reader store.

</details>

## License

[MIT](./LICENSE)
