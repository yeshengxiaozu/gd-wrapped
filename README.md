# GD 年度回顾 · GD Wrapped

纯本地、零上传的 Geometry Dash 年度回顾网页工具。文件仅在浏览器内存中通过 Worker 串行解码，完成后立即释放原始缓冲；不联网、不写入持久存储。

## 双形态输出

1. **零构建静态站（可挂载 Cloudflare Pages `pages.dev`）**：`site/`
   - 原生 ES Modules + Dedicated Module Worker + 严格 CSP（`style-src 'self'`、`connect-src 'none'`）
   - 本地预览：`npm run preview`（默认 `http://127.0.0.1:8080/`）
   - 部署到 Pages 时直接以 `site` 作为静态输出目录（已包含 `site/_headers`）
2. **离线单文件 HTML（可直接双击 `file://` 打开）**：`dist/gd-wrapped.html`
   - 构建命令：`npm run build:html`（零依赖打包脚本 `scripts/build-standalone.mjs`，内联 CSS、JS 与 Blob Worker，仍保留 `connect-src 'none'`）
   - 若运行环境限制 `file://` Blob Worker，自动回退为分片异步页内解码

## 功能与口径

- **默认 A + B**：默认包含 BetterInfo `normalCompletions`（A 组）与原版保守会话候选（B 组），顶栏「仅 BetterInfo 通关时间」开关实时重算所有数字、图表、日历、明细和导出。
- **中英文切换 & 明暗双色**：`中文 / EN` 一键切换所有界面、审计原因、错误提示与导出文案；参考 Contour 测绘图纸视觉（冷白方格纸 + 朱红 / 深蓝图石板 + 薄荷绿）。
- **截止时间 (UTC+8)**：默认取当前导入时间并封顶当年 `12-31 23:59:59`；报告页可手动微调截止时间（最晚不超过当年 `12-31 23:59:59`），实时重算。
- **导出**：JSON（汇总 + 明细 + 审计漏斗）、CSV（UTF-8 BOM + 公式注入转义）、离线单文件 HTML 报告（全字段 HTML 转义、零外链、零脚本）。
- **合成示例**：未导入真实存档时可点击「载入合成示例」预览全部交互（纯随机合成数据，不含任何真实存档）。

## 测试

```bash
npm test          # 合成 DAT / XML / JSON / 边界用例（node --test）
npm run build:html
npm run check     # 测试 + 构建单文件 HTML
```

> 真实 `.dat` 备份、个人报告与 `dist/` 构建产物均已列入 `.gitignore`，请勿提交真实存档。
