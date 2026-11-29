# 设计理念、核心优势与架构说明

> 返回 [README](../README.md) · 查看 [更新日志](../CHANGELOG.md)

**Literature Reader MCP** 不是又一个“把 PDF 切成向量碎片塞进通用聊天框”的轻量 RAG 玩具，而是专门面向 **数学／物理／信号处理／计算机科学专著与硬核论文精读** 的本地自托管文献工作台与 MCP 服务底座。

---

## 一、为什么不直接用向量切片 RAG 或普通 PDF MCP？

在精读《压缩感知》《凸优化》《高维概率》《傅里叶光学》这类强推导型专著时，通用方案通常会在 4 个地方卡壳：

| 维度 | 普通向量 RAG / 封闭网页工具 | 通用 PyMuPDF / eBook MCP | Literature Reader MCP |
| --- | --- | --- | --- |
| **检索信噪比** | 全库混搜，常见词把不同学科搅在一起 | 往往直接传本地绝对路径或整库无隔离 | **课题书单 + 独立 Token 硬隔离**，支持动态书单文件夹与一键客户端配置 |
| **证明与公式完整性** | 固定长度切块，常把“定理条件”和“证明引理”切断 | 双栏排版、矩阵、上下标易抽乱码 | **MinerU 公式块级解析 + 目录边界 `[startOrdinal, endOrdinal)` + 相邻公式自动召回（`adjacentEquations`）** |
| **幻觉与写安全** | AI 笔记、概要与原书切片混在同一个向量库里 | 缺乏写保护或审批机制，容易误改本地文件 | **原文 vs AI 概要/笔记严格隔离**（重解析自动标 `stale`）+ **Human-in-the-Loop 网页审批事务** |
| **看图与阅读体验** | 多被锁死在封闭网页聊天框，难以联动本地代码和笔记 | 纯文本 CLI 视角，缺少跨端同步阅读器 | **多模态原图直出（`reader_get_figure`）** + **瑞士学术风 Web 阅读台**（护眼底色、KaTeX、无损 LaTeX 复制、移动端流式 PDF） |

---

## 二、四大核心架构优势

### 1. 用「课题书单 + 独立密钥」做上下文硬隔离
全库积累数百本专著与论文后，搜一个高频学术词（例如 *kernel*、*duality*、*entropy*、*operator*）很容易把光学、统计、优化的结果混在一起污染模型上下文。

- 每枚密钥在服务端通过 `resolveDocumentSet` 严格限定在授权的**指定书单（Sets）**、**动态书单目录（Set Folders，可选递归）**或**全部书籍动态视图（`set_all_library`）**内。
- 在 Web 管理页勾选调整密钥授权后**立即生效，无需重新分发 Token**。
- 配合一键客户端安装器，可直接把对应课题的凭据写入工作区配置（Antigravity 使用 **3 文件热加载工作区插件**，仅含 `plugin.json`、`mcp_config.json` 与 `rules/AGENTS.md`，由默认 Agent 按 **1 倍标准配额**自动加载与调用，避免自定义 Agent 的高倍率消耗）。

### 2. 「目录树 → 小节边界 → 游标分页」+ 相邻公式块自动召回
数学和理工科证明最怕把定理陈述与紧随其后的核心公式切散：

1. **精准小节阅读**：AI 先调用 `reader_get_outline` 拿到轻量目录及起止块序 `[startOrdinal, endOrdinal)`，再通过 `reader_read_passage` 按游标分页读取整节内容；服务端渲染层剥离内部 block ID 与 bbox 坐标，仅保留清晰的 `# 标题`、`[p.页码]` 与原始 LaTeX。
2. **检索自动带出相邻公式块（`adjacentEquations`）**：MinerU 解析教材时，经常把“引导文字”拆成 `paragraph` 块，把紧接其后的数学式拆成独立的 `equation` 块。`reader_search_passages` 命中正文块时会自动扫描紧邻且连续的独立公式块（前邻最多 2 块、后邻最多 2 块，遇到非公式块停止），一次检索即可看清定理叙述与对应公式。

### 3. 严格的「原文 vs AI 概要」证据隔离与人工审批边界
- **证据分级**：`reader_get_outline` 返回的 AI 概要明确标记为“非原文证据”（`summaryIsSourceText: false`），原文重新解析后如 SHA-256 内容哈希变化还会自动标为 `stale`；附件笔记同样以 `sourceKind` 独立区分，防止 AI 引用自己或他人先前的笔记造成自循环幻觉。
- **所有写操作走网页人工审批**：AI 对文献分类（`reader_propose_organization`）、空目录清理（`reader_propose_folder_cleanup`）、书单增删（`reader_propose_set_management`）及附件笔记（`reader_propose_attachment_management`）**只能提交待确认方案**。用户在浏览器预览每条变更细节后点确认，服务端在单事务内重检权限、版本与 24 小时有效期，任一冲突整批回滚。

### 4. 原生多模态看图闭环 + 瑞士学术阅读工作台
- **一步内联看图（`reader_get_figure`）**：结构化正文中的 `[图]` 保留内容寻址标识 `assetRef=sha256/...`，模型一次调用即可获取原图字节（上限 1 MiB）及图题页码，对照正文讲解几何示意图、电路框图或实验曲线。
- **跨端协同阅读台**：
  - **白纸 / 暖纸 / 暗色** 三种护眼底色，支持多标签并排阅读（`/?doc=<id>&page=...&ordinal=...`）。
  - **双模公式排版 + 100% 无损原文复制**：阅读时用双层 LRU 缓存的 KaTeX 渲染公式，但框选 `Ctrl/Cmd + C` 或点段落复制时，剪贴板拿到的永远是**干净的原始 LaTeX 源码**。
  - **`[p - 2, p + 10]` 流式省流 PDF 阅读器**：服务端通过 `pdfinfo` + `pdftoppm` 按需输出渐进式 JPEG 单页，配合前端虚拟滑窗与 Service Worker 缓存，既突破移动端浏览器无法内嵌原版 PDF `<iframe>` 的限制，又适合在 SSH / Tailscale 远程低带宽环境下平板伴读。

---

## 三、系统整体架构

```mermaid
flowchart LR
  subgraph Sources["文献输入源"]
    PDF["本地 PDF / 文件夹"]
    EPUB["本地 EPUB"]
    Zotero["Zotero Desktop MCP (可选增量同步)"]
  end

  subgraph Engine["解析与存储引擎 (SQLite + Blob Store)"]
    MinerU["MinerU 云端版面/公式解析"]
    EpubLocal["本机 EPUB 解析器"]
    Canonical["块规范化 + 内容寻址资产 + 目录树"]
    FTS["SQLite FTS5 全文索引 (中文分词 + 双字索引)"]
  end

  subgraph WebUI["瑞士学术风 Web 工作台 (React + PWA)"]
    Shelf["文献书架 / 多分支目录 / 书单"]
    Reader["多标签阅读器 (KaTeX + 流式 PDF + Ctrl+K 检索)"]
    Admin["密钥书单隔离 / 客户端一键安装 / AI 提案审批"]
  end

  subgraph Agents["外部 AI 伴读客户端 (Streamable HTTP /mcp)"]
    AGY["Antigravity (3 文件热加载插件 · 1x 默认 Agent)"]
    Other["Claude Code / Codex / pi"]
    Notes["本地课题笔记 (context.md / 验证代码)"]
  end

  PDF --> MinerU --> Canonical
  EPUB --> EpubLocal --> Canonical
  Zotero -->|"只读拉取元信息与本地附件"| MinerU
  Canonical --> FTS
  FTS --> WebUI
  Canonical --> WebUI
  FTS -->|"reader_search_passages + 相邻公式"| Agents
  Canonical -->|"outline / passage / figure"| Agents
  Agents -->|"读写本地笔记"| Notes
  Agents -->|"propose_* 写提案"| Admin
```

---

## 四、推荐实战工作流：平板 / Web 精读 + Coding Agent 伴读沉淀

1. **按课题建书单与密钥**：例如把当前精读的 2–5 本核心专著与几篇关键论文放入「压缩感知与锥几何专题」书单，创建一枚**只读密钥**并一键写入课题工作区的 `.agents/plugins/literature-reader/`。
2. **平板或大屏读原书**：用浏览器（或安装成 PWA 桌面应用 / 平板开启「流式省流」）翻阅原书推导；想跨多本书定位某个记号时，在阅读器直接按 `Ctrl / Cmd + K` 跳转新标签对比。
3. **卡壳时让 Agent 查原文补推导**：在课题目录里向 Antigravity / Claude Code / Codex 提问（例如：“结合本书第 9 章和 Vershynin 第 7 章，补全这个高斯宽度相变界在原书里的前置引理”），Agent 会只在这个课题书单内精确检索、自动连带读取相邻公式与原图。
4. **知识增量沉淀**：核验无误后，把记号对照表、跳步证明补全和数值验证脚本沉淀进该课题目录下的本地 `context.md`，形成长期可复用的个人研究笔记库。
