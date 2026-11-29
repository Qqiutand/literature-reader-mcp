<div align="center">

# Literature Reader MCP

**面向硬核教材与论文精读的本地文献库与 MCP 服务**

管理本地 PDF / EPUB 与 Zotero 文献，在网页中舒适阅读并按专题书单为 AI 编码助手授权；<br />
保留完整章节、公式与插图，且所有整理与笔记写操作均须人工在网页确认。

[核心特点](#核心特点) · [界面速览](#界面速览) · [快速开始](#快速开始) · [MCP 权限与安全边界](#mcp-权限与安全边界) · [English](./README.en.md)

</div>

![文献库书架与多分支目录](./docs/screenshots/01-library.png)

---

## 核心特点

- **按课题书单隔离上下文**
  全库统一收藏，按课程或研究方向组建书单并签发独立密钥，让 AI 只在当前在读的几本核心教材与论文中检索，不被其他学科文献干扰；权限调整即时生效，无需更换密钥，并支持一键写入 `Antigravity`、`Claude Code`、`Codex`、`pi`。

- **忠于原书的结构化精读**
  基于 MinerU 与本机 EPUB 解析，完整保留章节目录、数学公式与原书插图；检索命中段落时自动带出紧邻公式，AI 可按目录小节深入推导并直接查看原图，避免传统向量切片把定理条件与公式拆散。

- **原文证据隔离与人工审批**
  AI 生成的概要与读书笔记同原书正文严格区分，原文重新解析后旧概要会自动标记过期；所有分类调整、书单增删与笔记写入均只提交待确认方案，由你在网页核对后批量批准执行。

- **安静顺手的学术阅读台**
  支持多分支学科目录与 Zotero 增量同步；提供白纸／暖纸／暗色多标签阅读、`KaTeX` 公式排版（框选或按钮复制仍还原纯净 LaTeX 源码）、`Ctrl / Cmd + K` 全库检索，以及适配平板和远程低带宽的流式 PDF 浏览。

---

## 界面速览

![暖纸结构化阅读、章节目录与原书插图](./docs/screenshots/02-reader.png)

*章节目录导航、护眼底色、公式排版与原书插图同屏阅读，复制直接获得原始 LaTeX*

| 课题书单与细粒度权限隔离 | 人工确认的 AI 整理与笔记提案 |
| :---: | :---: |
| ![按书单与目录动态隔离 AI 视野](./docs/screenshots/03-scoped-access.png) | ![网页端逐条核对并批准变更](./docs/screenshots/04-approvals.png) |
| *按书单隔离 AI 视野，区分直读与需审批权限* | *所有分类、书单与笔记变更均在网页人工确认后生效* |

---

## 快速开始

需要 **Node.js 24+** 与 **pnpm**；建议同时安装 `poppler`（`pdftoppm` / `pdfinfo`）以自动生成 PDF 真实封面与流式单页预览。

```bash
pnpm install
pnpm build
pnpm start
```

打开 <http://127.0.0.1:3210>（默认仅监听本机，数据保存在 `~/.local/share/literature-reader`，不会混入代码仓库）：

1. **导入文献**：在「系统设置」填入 MinerU Token（EPUB 无需 Token）后直接拖拽导入 PDF / EPUB，或一键从本地 Zotero 增量同步。
2. **组织书单**：按多分支学科目录整理文献，为不同课程或研究课题创建独立书单。
3. **连接 AI 客户端**：在「密钥」页签发只读或整理密钥并绑定书单，点击「配置客户端」一键写入目标项目。

---

## MCP 权限与安全边界

MCP 端点为 `http://127.0.0.1:3210/mcp`（Streamable HTTP + Bearer Token）。

| 权限分组 | 覆盖能力 | 执行方式 |
| --- | --- | --- |
| **读取文献** | 列出授权书单与文献、查看目录与概要、全文及相邻公式检索、分页精读、内联查看原图、读取附件与笔记 | 直接生效 |
| **导出原文** | 分段导出 Markdown、提取图片资产或打包整本图文 ZIP | 直接生效 |
| **元数据与概要** | 修改显示标题与作者、保存标明 AI 来源的文献概要 | 直接生效 |
| **整理与笔记** | 调整文献分类、清理空目录、管理书单成员、撰写或更新 Markdown 笔记 | **仅生成提案，需网页人工批准** |

### 客户端一键配置路径

| 客户端 | 工作区配置路径 | 全局配置路径 |
| --- | --- | --- |
| **Antigravity** | `.agents/plugins/literature-reader/`（3 文件热加载插件） | 仅工作区 |
| **Claude Code** | `.mcp.json` | `~/.claude.json` |
| **Codex** | `.codex/config.toml` | `~/.codex/config.toml` |
| **pi** | `.pi/mcp.json` | `~/.pi/agent/mcp.json` |

---

<details>
<summary>进阶配置、Zotero 同步、开发测试与旧库迁移</summary>

- **安装本机命令行启动器（Linux / macOS）**：运行 `node scripts/install-launcher.mjs` 后即可直接执行 `literature-mcp`；支持 `--port`、`--data-dir` 以及环境变量 `LITERATURE_READER_PORT`、`LITERATURE_READER_DATA_DIR`、`LITERATURE_READER_ALLOWED_HOSTS`。
- **Zotero 增量同步**：打开 Zotero Desktop 并运行本地 Streamable HTTP MCP 插件后，可在管理页只读镜像分类层级并同步本地附件（端口与存储路径可在「系统设置」调整）。
- **PWA 桌面端**：通过浏览器地址栏安装为独立桌面窗口，静态资源、数学字体与封面均启用本地缓存。
- **开发与测试**：运行 `pnpm typecheck`、`pnpm test`、`pnpm build`；并行开发可运行 `pnpm dev` 与 `pnpm dev:ui`。重新生成展示截图可执行 `node --import tsx scripts/generate-showcase.ts`。
- **旧版 DSH Study Reader 迁移**：停止服务后运行 `node --import tsx src/migrate-dsh.ts --dry-run` 预检，确认后去掉 `--dry-run` 即可去重迁移原库数据。

</details>

## License

[MIT](./LICENSE)
