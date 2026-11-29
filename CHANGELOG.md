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
- **精简并升级双语 README 与 4 张 16:9 界面展示图**：
  - 更新 [`scripts/generate-showcase.ts`](scripts/generate-showcase.ts)，生成 4 张精简、结构饱满的界面展示图至 [`docs/screenshots/`](docs/screenshots/)（10 本合成分类书架、含公式与几何插图的暖纸结构化阅读器、书单与权限隔离编辑器、AI 提案网页审批台）。
  - 精简重构中文 [`README.md`](README.md) 并新增独立英文版 [`README.en.md`](README.en.md)，突出课题书单隔离、原书结构保真、原文证据隔离与人工审批四大核心特点，去除冗余实现参数细节。

## [0.1.0] - 2026-11-28

- Initial open-source release of Literature Reader MCP（已包含检索结果自动带出相邻公式块 `adjacentEquations`）。
