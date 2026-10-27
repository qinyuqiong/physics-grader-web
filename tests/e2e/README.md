# tests/e2e — 真实浏览器全链路测试

被测对象是**真实运行的产品**：真实 `server/app.py`（SQLite + 口令会话）+ mock LLM 上游 +
Chromium 真实点击。覆盖范围从登录一路到学情报告导出，共 84 项断言。

## 为什么放在仓库里

这套脚本原本写在系统临时目录，被系统清理过两次（一次连同图片夹具一起丢失，只能重建）。
它是目前唯一能抓到「浏览器端集成缺陷」的测试——历史上抓到的 P0 级问题：

| 缺陷 | 单测/冒烟为何漏掉 |
| --- | --- |
| `index.html` 从未加载 `adapters/cloud.js`、`adapters/local.js` | 单测直接 require 模块，不看脚本图 |
| PATCH 白名单漏 `standard_answer_images`，上传提交必 400 | 冒烟当时没覆盖该字段 |
| 取图未过 `storage.imageUrl`，判分全 404 | e2e 注入了自己的取图实现 |
| 缩略图不跟随旋转、姓名图删除后裂图 | 纯 DOM 交互，无逻辑可测 |
| 静态目录白名单漏 `ui/`、`views/` | 只有「按 index.html 遍历脚本」才发现 |

## 运行

```bash
# 一次性安装（只需一次）
npm i playwright && npx playwright install chromium
# 若 playwright 装在别处，用 NODE_PATH 指向其 node_modules

# 一键：生成夹具 → 起 mock LLM → 起服务 → 跑测试 → 清理
./scripts/e2e.sh

# 或经统一门禁
./scripts/ci.sh --e2e
```

可用环境变量：`E2E_PORT`（默认 8741）、`E2E_MOCK_PORT`（8822）、`E2E_PASSWORD`、
`E2E_DIR`（工作目录）、`E2E_KEEP=1`（保留工作目录与截图）。

单独跑（服务已在运行）：

```bash
E2E_BASE=http://127.0.0.1:8731 E2E_MOCK=http://127.0.0.1:8812 \
E2E_DIR=/tmp/e2e E2E_PASSWORD=你的口令 node tests/e2e/ui_flow.js
```

## 文件

| 文件 | 作用 |
| --- | --- |
| `ui_flow.js` | 主测试：登录 → 向导 → 提交 → 闸门 → 判分 → 复核 → 定稿 → 学情报告 |
| `mock_llm.js` | OpenAI 兼容的 mock 上游（SSE 流式；`/mock/config` 可切换闸门结果、判分延迟、姓名置信度） |
| `fixtures.js` | 纯 node 生成 2×2 PNG 夹具（零依赖，不把二进制塞进仓库） |

## 注意

- **mock 只验证流程与契约，不验证判分质量**：固定返回「李柯 5/10」。真实识别准确度必须用
  真 Key 跑真实作业，这一点不可被绿测掩盖。
- 断言依赖固定数字（65.0%、8/10、`2,0,2,100.0%,重讲`），改动 mock 返回内容时必须同步更新断言。
- 测试会清空「本地测试班」名册做隔离，避免历史数据触发判分前的缺交弹窗。
- 判分结束会触发一次详情重绘，断言复核卡/报告前要等重绘（否则读到旧 DOM）。
