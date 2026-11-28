# 教材多子图调查与回归验证

## 范围与结论

样本：`doc_example_ textbook`，PDF 第 117、118 页（书内印刷页码 101、102）。

主要问题是 **MCP 文本渲染隐藏了无图题的图片**，不是子图资产未入库。数据库使用 `chunks(document_id, ordinal, data)` 保存段落和图片，没有单独的 passages 表；`content` 保存目录和 Markdown。

五张图片同时存在于 MinerU 原始 JSON、ZIP、`normalized-0.json`、SQLite `chunks` 和 `assets/`。磁盘资产 SHA-256 正确，且与 ZIP 内的相应 JPEG 逐字节一致。

另外存在独立的上游标签切分问题（见下文），本次未重切图片或修改原始 caption。

## 原始证据

数据根目录：`~/.local/share/literature-reader/`。

保留的解析任务：`jobs/job_example_batch/`，包含 `part-0.pdf`、`result-0.zip` 和 `normalized-0.json`。

ZIP 内：

- `526c9910-0763-4de4-9241-c991cc1d2c1c_content_list_v2.json`
- `526c9910-0763-4de4-9241-c991cc1d2c1c_content_list.json`
- `526c9910-0763-4de4-9241-c991cc1d2c1c_model.json`
- `layout.json`
- `full.md`
- 原 PDF 和图片资产

v2 JSON 按页分组，索引从零开始；对应 `payload[116]` 和 `payload[117]`。下表的 caption 为 v2 `content.image_caption` 的内容。

| PDF 页 | v2 页内索引 | chunks ordinal | caption | BBox | 资产 SHA-256 |
| --- | --- | --- | --- | --- | --- |
| 117 | 0 | 1437 | `[]` | `[72,71,457,200]` | `fa45c5419ed08afa34d02a79260cead21ae6c6d09d348e72ccbd2c028e12eb51` |
| 117 | 1 | 1438 | `f > 0`、`FIGURE 5.4` | `[72,230,403,431]` | `8fbad55cbe6cf5bcccd3fc09170a71569a7f85b627407aa03f5ff00011bc5008` |
| 118 | 0 | 1446 | `[]` | `[65,71,340,161]` | `866210942c44e0d8125824f6811edfa865eeadd9b1a3008f3311c40fa97f8127` |
| 118 | 1 | 1447 | `[]` | `[72,161,347,272]` | `3f1bd0e3d640de9d33e1e401b48ac853f6863398db7d2382ea69a7d5266c2e75` |
| 118 | 2 | 1448 | `FIGURE 5.5` | `[77,274,352,378]` | `3c35318c8bf19f6aafea2f9d9af079b9349d2f399e8be6dbf2560d7340abf92b` |

每个资产句柄为 `sha256/<上表哈希>`。注意 ZIP 文件名中的哈希不是本项目资产内容哈希，不应将二者混用。

原始图像记录及相邻图题段落的精简副本见 `test/fixtures/fourier-optics-subfigures.json`；它保留原始内容和 BBox，没有附带教材图片。自动测试使用不同的合成 JPEG-shaped 字节验证各子图的独立寻址。

## 根因与修改

`src/mcp-text.ts` 的 `blocksToText()` 原先在 switch 判断图片类型之前执行：

```ts
if (!text.trim()) continue
```

因此，数据库及 `structuredContent` 中虽然都有完整的子图块，供 Agent 阅读的 `content.text` 却跳过了无 caption 的图片。每组只剩最后一张有图题的子图。

修改为只跳过空的非图片块：

```ts
if (!text.trim() && b.type !== 'image') continue
```

所有图片按原顺序分别输出 `[图] (无图题) · assetRef=...` 或原图题及资产句柄。同一渲染函数也用于解析后的附件正文，因此附件获得相同修复。没有新增批量取图 API，也没有猜测或改写各子图与图题的语义对应。

`reader_get_figure`：

- Zod Schema 维持 `.default(true)`；`readFigure()` 也显式默认 `inline = true`。
- 渲染层未传 inline 时同样按内联处理；只有显式 `false` 才采用路径模式。
- 内联成功只返回图片块和元数据文字，不附带 `用 view_image 或 read 打开...` 的提示。
- `inline=false` 仍提供路径和原有看图提示。
- 保留 1 MiB 内联上限及超限报错；错误提示要求显式 `inline=false` 重试，不会宣称已成功内联或静默改变行为。

## 上游残留问题与最小建议（未实施）

对照原 PDF 与五张实际 JPEG：

1. Figure 5.4 的两幅图在本版 PDF 上是上下排列，不是左右排列。第一张是会聚透镜，第二张是发散透镜。第一张切图未包含其下方的 `f > 0` 标签；MinerU 将该标签放进第二张记录的 `image_caption`，与 `FIGURE 5.4` 连在一起。粘连结果 `f > 0FIGURE 5.4` 在归一化产物及数据库中已存在，不是 MCP 重新绑定造成的。
2. Figure 5.5 的三种光路均已提取，但第一张底部的 `(a)` 被切到第二张图片顶部；第二张还包含自己的 `(b)`。

因此，本次修复恢复的是五张现有子图的可发现性，**不代表上游标签边界也已修复**。

如果还需要完整图组及标签，最小候选方案是按已确认的相邻图片 BBox 在原 PDF 上做 union 裁剪，保留子图间隙中的标签：

- Figure 5.4 候选 union：`[72,71,457,431]`。
- Figure 5.5 候选 union：`[65,71,352,378]`。

这些是原 JSON 坐标，不能直接当作 PDF point 使用。实施前须核对 MinerU 输出坐标与 PDF 页尺寸、旋转及页面变换，再转换为裁剪区域并视觉验证。需要逐个保留子图时则须分别调整包含标签的区域；不能凭最后一个 caption 自动归属所有邻近图片。

这类裁剪会产生新资产和替换引用，应单独确认范围及备份方案。当前没有重切图、重跑 MinerU、迁移表结构或修改线上数据。

## 验证与上线边界

自动验证：`npm run typecheck`、`npm test`，25 个测试文件、153 项测试通过。

`test/subfigures.test.ts` 验证原始 JSON 经 ZIP 归一化、数据库入库、MCP `reader_read_passage` 后，Figure 5.4 暴露两张、Figure 5.5 暴露三张独立图片；逐张验证默认内联、显式 true、显式 false 的返回结构、图片字节及提示语。已有未授权资产等测试继续通过。

另外以只读方式读取真实数据库，将该文献记录、原始 ordinal 和五张实际 JPEG 复制到临时数据库/资产目录，通过新版代码建立隔离的内存 MCP 服务验证：

- `reader_get_figure` 的 `inline.default` 为 true。
- 从 `startOrdinal=1437` 读取，暴露 Figure 5.4 的两张资产；从 `1446` 读取，暴露 Figure 5.5 的三张资产。
- 五张真实图片的三种模式均通过验证，共 15 次单图调用；内联解码后与原资产完全一致。
- 默认及显式 true 返回 `[image, text]`，没有重复查看提示；false 返回 `[text]`，保留路径提示。

`startOrdinal` 是严格顺序游标；从 1438 开始不会自动倒回 1437。读取完整 Figure 5.4 应从 1437 或更早开始。

本次现场证据与隔离验证报告保存在 `/tmp/lr-subfigure-investigation/`，包括 `assets.png`、`pdf-page-117.png`、`pdf-page-118.png`、`verification.json` 和 `verify.mts`。临时报告不是持久发布工件。

隔离验证不等于端口 3210 已加载新代码；本次未重启线上服务。服务重启并刷新 MCP 连接后，还应核对线上 Schema 和这两个游标的正文输出。
