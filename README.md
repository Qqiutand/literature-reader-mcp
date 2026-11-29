# Literature Reader MCP

**A self-hosted, local-first academic library & Model Context Protocol (MCP) server built for deep STEM textbook and paper study.**  
Organize PDFs & EPUBs in a Swiss-editorial browser workspace, and grant AI coding/research agents (`Antigravity`, `Claude Code`, `Codex`, `pi`) **booklist-scoped, formula-intact, citation-accurate** access to original texts—with strict evidence separation and human-in-the-loop approval for every library write.

[English Overview](#english-overview) · [中文完整说明](#中文完整说明) · [设计理念与架构详解](./docs/architecture-and-features.md) · [Changelog](./CHANGELOG.md)

---

## UI Showcase

![Swiss Academic Library Shelf](./docs/screenshots/01-library-shelf.png)

| Warm-Paper Structured Reader (KaTeX + Outline) | `Ctrl / Cmd + K` Full-Text Search (Books & Notes) |
| :---: | :---: |
| ![Structured Reader with KaTeX and Outline](./docs/screenshots/02-structured-reader.png) | ![Full-Text Search across Books and Notes](./docs/screenshots/03-fulltext-search.png) |
| **Scoped Keys & 1-Click Client Installer** | **Human-in-the-Loop Proposal Approvals** |
| ![Scoped Keys and Antigravity 3-File Plugin](./docs/screenshots/04-scoped-keys-antigravity.png) | ![Human-in-the-Loop Approvals Queue](./docs/screenshots/05-human-approval.png) |

> All screenshots above are generated from a synthetic demo library via [`scripts/generate-showcase.ts`](./scripts/generate-showcase.ts).

---

## Why Literature Reader MCP?

Most AI reading tools either chunk entire libraries into disconnected vector RAG snippets or lock your reading inside a closed web chatbox. **Literature Reader MCP** pairs a curated academic reader with your everyday local coding/research agents:

| Pain Point in STEM Deep Reading | Generic Vector RAG / PDF Extractors | Literature Reader MCP |
| --- | --- | --- |
| **Cross-topic noise** | Searching *kernel*, *duality*, or *entropy* mixes unrelated books | **Booklist (`Set`) & dynamic-folder token isolation** locks each workspace to 2–5 core references |
| **Broken theorems & equations** | Fixed-size chunking or naive PDF text extraction mangles formulas and cuts lemmas from proofs | **Outline `[startOrdinal, endOrdinal)` ranges + automatic adjacent equation recall (`adjacentEquations`)** |
| **AI note vs. source confusion** | AI summaries get re-indexed alongside original paragraphs | **Strict evidence tagging**: AI summaries (`summaryIsSourceText: false`, auto-marked `stale` on re-parse) & notes never masquerade as source text |
| **Unsafe library mutations** | Agents directly rewrite folders or files | **Human-in-the-loop proposals**: organization, cleanup, booklists, and notes require browser approval |
| **Tablet / remote reading** | Heavy raw PDFs fail in mobile `<iframe>` embeds and burn SSH/Tailscale bandwidth | **Sliding-window `[p - 2, p + 10]` progressive JPEG PDF streamer**, eye-care tones, and lossless raw LaTeX copy |

```mermaid
flowchart LR
  Src["PDF (MinerU) · EPUB · Zotero Sync"] --> Core["Canonical Blocks · Outline Tree · SQLite FTS5"]
  Core --> Web["Swiss Editorial Web Workspace (KaTeX · Streaming PDF · Ctrl+K)"]
  Core -->|"Scoped Bearer /mcp (Sets + Adjacent Equations + Figures)"| Agents["Antigravity (1x Default Agent) · Claude Code · Codex · pi"]
  Agents -->|"Verify & synthesize into local notes"| Notes["Project context.md & Code"]
  Agents -->|"propose_* batches"| Approvals["Browser Approval Queue"]
```

---

## English Overview

### Key Capabilities

- **Scoped MCP Access by Booklist (`Sets`) & Dynamic Folders**: Isolate each course or research project with its own Bearer token. Grant individual booklists, dynamic booklist folders (with optional recursion), or full-library access (`set_all_library`). Edit scopes anytime without rotating tokens.
- **Section-Intact Reading & Adjacent Equation Recall**: Agents navigate via `reader_get_outline` (`[startOrdinal, endOrdinal)`) and cursor-paginated `reader_read_passage`, while `reader_search_passages` automatically attaches adjacent standalone `equation` blocks (`adjacentEquations`) so theorem intros never lose their formulas.
- **Native Multimodal Figures (`reader_get_figure`)**: Inline delivery of original book figures (`sha256/...`, up to 1 MiB) with caption and page metadata in one tool call.
- **Swiss Academic Print Web Workspace**:
  - **Contextual 3-Mode Sidebar** (`Library` / `Sets` / `Keys`) preserving Zotero-grade compact folder trees without double-sidebar clutter.
  - **Real Cover Thumbnails**: Automatic page-1 PDF cover rendering (via `poppler` `pdftoppm`) and embedded EPUB cover extraction, cached immutably by SHA-256 content hash, with deterministic clothbound/folio fallbacks.
  - **Dual Views**: Switch between a 2-column cover showcase (for books) and a dense flat single-column index (for papers).
  - **Full-Screen Multi-Tab Reader (`/?doc=<id>`)**: Open multiple textbooks side by side in standalone tabs with **White / Warm Paper / Dark** eye-care modes, dual-tier LRU-cached KaTeX formula rendering (delimited `$...$` / `$$...$$` plus bare-LaTeX inline expressions), **100% lossless raw LaTeX copy** (`Ctrl/Cmd+C` & per-paragraph copy), and outline/page jumping.
  - **Low-Bandwidth Sliding-Window PDF Streamer (`[p - 2, p + 10]`)**: Server-rendered progressive JPEG page streaming (`pdfinfo` + `pdftoppm`) with virtualized page slots, debounced scroll cancellation, and immutable Service Worker caching—solving mobile Chromium/Android tablet PDF `<iframe>` blocks while saving remote bandwidth.
  - **`Ctrl / Cmd + K` Full-Text Search**: Instant SQLite FTS5 search across all book chapters, parsed attachments, and Markdown notes; open matched hits directly in standalone reader tabs (`/?doc=<id>&page=<p>&ordinal=<o>`) without closing search, or jump in split-pane preview with paragraph highlighting.
  - **Installable Local PWA & Remote Cache**: Service Worker + immutable HTTP/ETag (`304`) caching for instant loads even over SSH tunnels or Tailscale Serve.
- **Human-in-the-Loop AI Organization**: AI agents can propose folder classification, empty-folder cleanup, booklist updates, and Markdown study notes—nothing mutates your library structure until you review and approve the batch in the browser.
- **Incremental Zotero Desktop Sync**: Pulls collections, metadata, DOIs, and local `~/Zotero/storage` attachments via a local Zotero Streamable HTTP MCP plugin (`127.0.0.1:23120/mcp` by default, configurable in Settings).

### Quick Start

**Requirements**: Node.js `>= 24`, `pnpm`, and optionally `poppler` (`pdftoppm` & `pdfinfo` on `PATH` for real PDF cover thumbnails and the low-bandwidth/mobile streaming PDF reader: `sudo pacman -S poppler` / `sudo apt install poppler-utils` / `brew install poppler`).

```bash
pnpm install
pnpm build
pnpm start
```

Open <http://127.0.0.1:3210>. Data is stored outside the repository at `~/.local/share/literature-reader` by default.

---

## 中文完整说明

独立的本地学术文献库与 MCP 服务：在浏览器中导入、按多分支目录和专题书单管理 PDF／EPUB，通过 MCP 让 AI 精确检索和精读指定书单，或在网页审批保护下协助整理分类、书单与读书笔记。深度设计解析可查看 [设计理念与架构详解](./docs/architecture-and-features.md)。

### 启动与安装

需要 **Node.js 24+** 和 **pnpm**。建议本机安装 `poppler`（提供 `pdftoppm` 与 `pdfinfo` 命令，用于自动提取 PDF 第 1 页真实封面缩略图以及驱动移动端／省流模式下的流式 PDF 逐页渲染；未安装时封面自动回退为布面书脊样式）：

```bash
pnpm install
pnpm build
pnpm start
```

打开 <http://127.0.0.1:3210>。服务默认仅监听本机 `127.0.0.1:3210`（可在「系统设置」修改默认端口，或配置允许的 Tailscale Serve 等反向代理域名）。

也可以安装本机快捷命令（Linux／macOS）：

```bash
node scripts/install-launcher.mjs
literature-mcp
```

安装器会在 `~/.local/bin/literature-mcp` 创建启动脚本（不覆盖已有同名文件），支持转发 `--port`、`--data-dir` 参数，也可通过环境变量 `LITERATURE_READER_PORT`、`LITERATURE_READER_DATA_DIR`、`LITERATURE_READER_ALLOWED_HOSTS` 配置。默认数据目录为 `~/.local/share/literature-reader`，启动器严格拒绝将数据目录放进代码仓库内。

浏览器支持 **PWA 桌面端安装**：打开管理页后点击浏览器地址栏右侧的「安装应用」图标（或侧栏左下角 `↓ 桌面端`），即可作为独立桌面窗口运行，静态资源、数学字体、封面与原文件均启用本地强缓存。

### 首次使用流程

1. 在「**系统设置**」填写 MinerU API Token（仅云端解析新导入的 PDF 正文结构时需要；EPUB 全程本机秒级解析，无需密钥）。
2. 点击右上角「**＋ 导入文献**」拖拽上传 PDF／EPUB 文件或整个文件夹，或切换到「从 Zotero 同步增量」。
3. 在左侧栏顶部切换 **`文献 | 书单 | 密钥`**：按学科目录整理文献（支持「书架双列 / 平铺列表」切换），创建专题书单。
4. 在「**密钥**」页创建访问密钥，绑定指定书单、动态书单目录或「全部书籍」，勾选功能权限。
5. 点击密钥的「**配置客户端**」，一键复制或直接写入 `Codex`、`Claude Code`、`Antigravity`、`pi` 的工作区配置。

---

### 阅读器与全库检索

- **多标签全屏阅读**：点击任意文献旁的 `↗`（或阅读栏右上角「↗ 新标签阅读」）可在独立标签页全屏打开 `/?doc=<id>&tab=...&page=...&ordinal=...`，同时并排研读多本教材。
- **`[p - 2, p + 10]` 流式省流 PDF 阅读器**：服务端通过 `pdfinfo` + `pdftoppm` 按需将 PDF 渲染为渐进式 JPEG 单页，前端仅维持当前页前后 `[p - 2, p + 10]` 虚拟滑窗，并结合滚动防抖取消与本地不可变缓存（Service Worker），既解决 Android 平板／移动端浏览器无法在 `<iframe>` 中内嵌原版 PDF 的问题，又适合 Tailscale / SSH 远程低带宽浏览；桌面端亦可通过顶栏「流式省流」按钮按需切换。
- **护眼底色切换**：支持 **白纸 / 暖纸 / 暗色** 三种阅读底色（记忆在本地浏览器），同时作用于「结构内容」与流式 PDF 页面。
- **双层公式排版与无损原文复制**：切到「结构内容」页签时，顶栏可一键切换 `公式：排版 / 公式：源码`。公式渲染同时支持标准 `$...$` / `$$...$$` 定界符与基于严格模式 KaTeX 的无定界符裸 LaTeX 行内公式扫描（LRU 缓存，不卡顿）；**无论是否开启公式渲染，框选 `Ctrl/Cmd + C` 复制或点击段落右侧「复制」按钮，剪贴板拿到的始终是干净的原始 LaTeX 源码文本**（自动剔除页码分隔符和段落号噪声）。
- **`Ctrl / Cmd + K` 全库正文检索**：随时按 `Ctrl + K`（Mac 为 `⌘K`）或点顶栏「⌕ 全文检索」，通过 SQLite FTS5 跨全库或指定书单的正文、章节标题、解析附件与 Markdown 笔记实时检索；点击命中条目可直接在新标签页打开对应页码（不关闭检索弹窗，方便连续查阅多本书），也可点击右侧「本页预览」在分栏视图中跳转并高亮目标段落。

---

### 数据关系与权限模型

- **多分支分类树**：每篇文献可同时归入多个学科分类，不复制文件；父分类计数自动按文献去重，无任何分类关联的文献归入「未分类」。
- **书单与书单目录树**：书单独立维护自己的层级目录树；密钥既可单独勾选书单，也可勾选书单目录开启「整夹动态授权」（目录内未来新增书单自动对该密钥生效），还可开启「全部书籍（包含今后导入）」（通过虚拟入口 `setRef: set_all_library` 访问，不落盘实体书单）。
- **修改权限不换 Token**：调整密钥的书单范围或功能权限保存后立即在服务端生效，无需重新分发 Token；撤销密钥后立即拒绝一切后续请求。

### MCP 工具与审批边界

MCP 端点：`http://127.0.0.1:3210/mcp`（Streamable HTTP + `Authorization: Bearer <token>`，**不使用 OAuth**）。

| 权限 | 暴露的 MCP 工具 | 生效方式 |
| --- | --- | --- |
| 读取文献 | `reader_list_sets`、`reader_list_documents`、`reader_get_outline`、`reader_search_passages`（自动附带相邻公式块 `adjacentEquations`）、`reader_read_passage`、`reader_get_figure`、`reader_list_attachments`、`reader_read_attachment` | 直接生效 |
| 导出原文 | `reader_export_markdown`、`reader_export_asset`、`reader_export_archive` | 直接生效 |
| 修改标题与作者 | `reader_rename_document`（带 `expectedVersion` 乐观锁） | 直接生效 |
| 维护概要 | `reader_write_summary`（独立标记 AI／人工来源，不冒充原文摘要） | 直接生效 |
| 管理分类 | `reader_list_folders`、`reader_propose_organization`、`reader_get_organization_status` | **仅生成提案，需网页人工批准** |
| 全库清理空目录 | `reader_list_library_folders`、`reader_propose_folder_cleanup`、`reader_get_folder_cleanup_status` | **仅限空分类提案，需网页批准** |
| 管理书单 | `reader_list_set_folders`、`reader_propose_set_management`、`reader_get_set_management_status` | **仅生成提案，需网页人工批准** |
| 管理附件与笔记 | `reader_propose_attachment_management`、`reader_get_attachment_management_status` | **仅生成提案，需网页人工批准** |

- **原生看图（`reader_get_figure`）**：正文与目录中的 `[图]` 行附带 `assetRef=sha256/…`；调用 `reader_get_figure` 默认直接内联返回原图（上限 1 MiB）及图题、页码与本地路径，多模态模型一次调用即可看图。
- **严格人工审批**：分类、书单、附件和空目录清理不提供任何 MCP 自动批准接口；批准时服务端在单事务内重新校验密钥权限、授权范围、对象版本与 24 小时有效期，任一冲突整批回滚。

---

### Zotero 增量同步

在「导入文献 → 从 Zotero 同步增量」点击「检查增量」核对后执行同步：

- **依赖插件**：需打开 Zotero Desktop 并运行本地 Streamable HTTP MCP 插件（如 `zotero-mcp`，默认监听 `http://127.0.0.1:23120/mcp`；端口与 `~/Zotero/storage` 路径均可在「**系统设置 → Zotero 增量同步**」中自定义并即时生效）。
- **同步机制**：调用 `get_collections`、`search_library`、`get_item_details` 只读拉取个人库（`libraryID=1`）目录树与附件，在独立根分类「**Zotero 文献**」下完整镜像原层级，自动维护「Zotero 文献」书单；改名或调分类只更新元数据，不重复消耗 MinerU 解析额度；绝不向 Zotero 写回或删除本地已有原文件。

---

### 客户端安装路径对照

| 客户端 | 工作区配置路径 | 全局配置路径 |
| --- | --- | --- |
| Codex | `.codex/config.toml` | `~/.codex/config.toml` |
| Claude Code | `.mcp.json` | `~/.claude.json` |
| Antigravity | `.agents/plugins/literature-reader/`（3 文件热加载插件：MCP + 规则，使用默认 Agent 保持 1x 配额） | 仅工作区 |
| pi | `.pi/mcp.json` | `~/.pi/agent/mcp.json` |

管理页支持先预览合并差异、自动备份原文件并可选写入 `.git/info/exclude` 防止误提交密钥，1 小时内支持一键撤销安装。

---

### 开发与测试

```bash
pnpm typecheck
pnpm test
pnpm build
```

开发模式可并行运行 `pnpm dev`（后端）与 `pnpm dev:ui`（前端 `127.0.0.1:5173`）。单测全部基于临时目录与合成 PDF／EPUB 运行，不触碰个人书库，不消耗云端额度。`src/vendor/dsh/` 下保留了 MIT 许可的 EPUB 与 MinerU 归一化基础组件。

<details>
<summary>附录：从旧版 DSH Study Reader 迁移书库（可选）</summary>

停止目标服务后运行（原库只读，不重复消耗解析额度）：

```bash
node --import tsx src/migrate-dsh.ts --dry-run
node --import tsx src/migrate-dsh.ts
```

默认读取 `~/.dsh/storages/study_reader.json` 与 `~/.dsh/study-reader/blobs`（可通过 `--dsh-home`、`--data-dir` 指定路径），校验 SHA-256 去重迁移原文件、解析块、分类与书单，并在目标库存在时自动先做 SQLite 备份。
</details>

## License

[MIT](./LICENSE)
