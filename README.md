# 物理作业批改 · Web 应用（physics-grader-web）

> 响应式 Web 批改工作台：**拍照上传 → 答案匹配闸门 → AI 判分 → 人工复核 → 全班统计 → 学情报告**。
> 替代原本地三段式（app.py + index.html + 桌面智能体判分），手机/电脑浏览器通用。

## 建设基线

设计文档（需求输入，先读它）：`../批改Web应用设计文档.html`（**v1.1 为本仓库建设基线**，含痛点分析、M1–M8 模块、F1–F6 流程、四表数据模型、P0–P3 优先级）。

## 双模式架构（一段话）

- **云模式（主）**：瘦前端 SPA + WorkBuddy 云 SDK 浏览器直连 + **浏览器端判分 worker**（页面内并发池，默认并发 3，判分中保持页面打开，刷新/重开按已完成学生续判）。免密钥多模态 LLM 仅限浏览器直连（平台禁 BFF 代理），故判分承载在浏览器端。
- **自部署模式**：同一前端 + 单端口 Python 服务（`server/`，标准库路线），Db=SQLite/JSON、Storage=本地目录、Auth=口令 cookie、Llm=`/api/llm` 代理持自备 Key（OpenAI 兼容流式）。判分 worker 为同一份代码，仅切换适配器。
- 切换方式：`config.js` 单文件 `MODE = 'cloud' | 'selfhost'` + 对应 endpoint/key。

## 目录规划（P0 填充，暂为空）

| 路径 | 用途 |
| --- | --- |
| `index.html` | 单页应用入口（无构建） |
| `config.js` | 模式开关 + 各适配器配置（`config/publicConfig.js` 为激活后真值，已 ignore） |
| `adapters/` | Db / Storage / Auth / Llm 四接口 × 两模式实现 |
| `grader/` | 判分 worker（并发池/队列/断点续判）+ Prompt 口径模板 |
| `server/` | 自部署模式 Python 单端口服务（读 `PORT`、绑 `0.0.0.0`） |
| `docs/` | 工程文档（spike 结论、部署记录等） |

## Git 约定

**分支模型**：`main` 为稳定主干，只放可工作状态；开发在功能分支进行，合并回 main：

- `feat/<主题>` 新功能（如 `feat/upload`、`feat/grading-worker`）
- `fix/<主题>` 缺陷修复
- `docs/<主题>` 文档变更
- 合并用 `git merge --no-ff` 保留分支记录；每个阶段结束打 tag（如 `v0.1.0`）

**提交规范**：Conventional Commits，`type(scope): 中文描述`，type ∈ `feat / fix / docs / chore / refactor / test / perf`；单一主题一提交；消息体写动机与验证方式。示例：

```
feat(grader): 判分 worker 并发池与断点续判

- 页面内并发池默认 3，流式入队，每生判完即落库
- 刷新/重入按 students.graded 跳过，失败学生可单独重判
- 验证：29 人任务端到端 ≈7~8min，关闭页面重入可续判
```

**提交前自查**：无 `.env` / 无学生数据文件 / 无 >1MB 二进制 / 无临时媒体（已被 `.gitignore` 拦截，`git status` 应干净）。

## 隐私声明

学生照片、成绩、名册属个人隐私，**严禁进入 git**（见 `.gitignore` 数据节）。历史数据留在项目根 `grading_data/`（不纳入任何仓库），备份另行管理。

## 运行与部署

待 P0 补充（本地运行方式、sites 发布参数：复用云服务 applicationId、静态站 `entryHtml`）。
