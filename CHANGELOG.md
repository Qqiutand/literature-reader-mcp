# 更新日志 / Changelog

All notable changes to **Literature Reader MCP** are documented in this file.

## [Unreleased]

### Changed
- **Antigravity 插件移除自定义 Agent（`agents/literature-reader.md`）并升级为默认 Agent 1x 配额方案**：
  - **原因**：Google Antigravity CLI `1.5.17+` 计费策略调整（GitHub Issue #1890），加载自定义 Agent（包括 `--agent` 参数、`.agents/agents/` 目录配置及插件 Agent）时，额度消耗倍率升至默认 Agent 的 **4 倍**，而默认 Agent 保持 **1 倍**标准消耗。
  - **变更**：[`antigravityBundle`](src/configuration.ts) 不再生成 `agents/literature-reader.md`，精简为 `plugin.json`、`mcp_config.json` 与 `rules/AGENTS.md` 三个文件；默认 Agent 自动加载插件内的 MCP 工具与 `rules/AGENTS.md` 规范，保持 1 倍标准消耗。
  - **规则增强**：更新插件生成的 `rules/AGENTS.md`，按加载模式（`direct` 显式写入 `mcp_<server>_reader_*` 工具前缀 / `lazy` 写入 `call_mcp_tool` 调用方式）给出主动核查原文、先拿 `setRef` 并复用、结合目录定位与检索（自动附带相邻公式块）及看原图的工作流指引。
  - **升级清理与残留消除**：在已安装旧版 4 文件插件的工作区勾选「替换」重新安装时，安装器会自动备份并移除遗留的 `agents/literature-reader.md` 及空的 `agents/` 目录（1 小时内撤销安装亦可恢复）；预览界面同步展示待清理文件并仅在实际存在旧版 `.agents/mcp_config.json` 时提示清理；移除无用的旧版 Antigravity 配置命名分支，并同步更新 Web 管理端插件文件数提示文案与文档。

### Added / Documentation
- **GitHub UI 展示截图与架构特性文档**：
  - 新增完全基于临时合成书库（不含任何个人书库或真实密钥）的可复现截图生成脚本 [`scripts/generate-showcase.ts`](scripts/generate-showcase.ts)，产出 5 张核心界面截图至 [`docs/screenshots/`](docs/screenshots/)（双列书架、暖纸 KaTeX 结构阅读器、`Ctrl+K` 跨书与笔记检索、课题书单密钥与 Antigravity 3 文件插件安装、AI 提案网页审批台）。
  - 新增 [`docs/architecture-and-features.md`](docs/architecture-and-features.md)，系统阐述项目面向硬核专著精读的设计理念、与通用向量 RAG / PDF 工具的对比、Mermaid 整体架构图及平板伴读实战工作流，并同步升级 [`README.md`](README.md)。

## [0.1.0] - 2026-11-28

- Initial open-source release of Literature Reader MCP（已包含检索结果自动带出相邻公式块 `adjacentEquations`）。
