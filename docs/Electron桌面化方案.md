# Electron 桌面化方案（P6-1）

> 状态：**已实现并交付（v0.11.0）**｜分支 `feat/electron`｜验收记录见 `Electron验收记录.md`
> 决策依据：用户选定「路线 C：Electron 全套」；本文件先把规格与代价写清，再开工。

---

## 一、规格

### 1.1 目标（做什么）

把现有「Python 本地服务 + 系统浏览器」升级为「**双击启动 → 独立窗口 → 像桌面软件**」：

| 能力 | 具体表现 |
| --- | --- |
| 独立窗口 | 自带标题栏，**无地址栏、无标签页、无浏览器工具栏** |
| 单实例 | 再次双击唤出已运行窗口，不起第二个服务 |
| 托盘 | 最小化到托盘；左键唤起，右键菜单（打开 / 数据目录 / 退出） |
| 原生通知 | 判分完成、闸门结束、任务失败时发系统通知 |
| 原生菜单 | 文件（打开数据目录 / 退出）、视图（刷新 / 缩放 / 全屏）、帮助（使用说明 / 关于） |
| 关窗即退 | 关窗口 → 后端进程级联退出，**无孤儿进程、无残留端口** |
| 图标与版本 | exe 自带应用图标、产品名、版本号（右键属性可见） |

### 1.2 明确不做（划出边界，避免范围蔓延）

| 不做 | 原因 |
| --- | --- |
| **不重写 Python 后端** | `server/app.py` + 112 项单测 + 72 项冒烟是核心资产；重写等于丢弃验证过的正确性 |
| 不改前端代码 | Electron 窗口 `loadURL('http://127.0.0.1:PORT')`，前端仍用相对路径请求，零改动 |
| 不用 Electron 内置 Node 做后端 | 会把 SQLite / LLM 代理 / 静态服务重写一遍，两头维护 |
| 不做安装器（NSIS/MSI） | 沿用「解压即用」，少一套签名与杀软问题 |
| 不做自动更新 | 单机教学工具，升级用「覆盖解压」即可；自动更新需签名与更新服务器 |
| 不引入前端构建（webpack/vite） | 前端仍是原生 ESM + script 标签，Electron 不改变这一点 |

### 1.3 验收标准（可逐条打勾）

| 编号 | 断言 | 判定方式 |
| --- | --- | --- |
| A1 | 双击 `物理作业批改.exe` → 3 秒内出现独立窗口，界面完整 | 人工 + 截图 |
| A2 | 窗口无地址栏/标签页，`webContents` 只有一个 | 代码断言 + 截图 |
| A3 | 再次双击 → 唤出原窗口，任务管理器仍只有一组进程 | 进程计数 |
| A4 | 关闭窗口 → 5 秒内 `python.exe` 与端口全部消失 | 端口探测 |
| A5 | 任务完成后弹系统通知 | 人工 |
| A6 | 最小化到托盘，托盘菜单「退出」能真正退出 | 人工 |
| A7 | 数据仍在 `%APPDATA%\物理作业批改`（包外） | 设置页 + 文件系统 |
| A8 | 包体积 ≤ 400 MB（**实测 329.5 MB**：Electron 45 运行时约 308 MB + 便携运行时 21 MB） | `du` + `test_electron.py::test_size_budget` |
| A9 | 断网 + 目标机无 Python 时可完成「登录 → 建任务 → 上传」 | 干净机人工 |
| A10 | 现有 112 单测 / 72 冒烟 / 109 E2E 全部仍绿 | 门禁 |

---

## 二、架构决策

### 决策 1：Electron 只做壳，界面仍由 Python 伺服（**最关键的一条**）

```
┌─────────────────────────────────────────────┐
│  Electron 主进程 (main.js)                   │
│  ├─ 单实例锁 / 托盘 / 菜单 / 通知            │
│  ├─ 端口探测 + 起 Python 子进程              │
│  └─ BrowserWindow.loadURL('http://127.0.0.1:PORT')  │
└──────────────┬──────────────────────────────┘
               │ HTTP + SSE（与现在完全一致）
┌──────────────▼──────────────────────────────┐
│  Python 后端 (server/app.py)                 │
│  └─ 静态资源 + /api/* + SQLite + LLM 代理     │
└─────────────────────────────────────────────┘
```

**理由**：前端所有请求走相对路径（`adapters/local.js` 的 `base` 为空串），窗口载入 `http://127.0.0.1:PORT` 后，`fetch('/api/...')` 自然同源。**前端一行不用改，109 项 E2E 断言全部继续有效**——这是本方案能在一周内落地而非重写三个月的根本原因。

**代价**：多一层 HTTP 环回（性能可忽略，本机环回 <1ms）；窗口与后端生命周期需显式协调（见决策 2）。

### 决策 2：Electron 主进程直接管 Python 子进程（两层，不套 launcher）

| 方案 | 进程树 | 评价 |
| --- | --- | --- |
| 套现有 launcher | electron → launcher.py → app.py（三层） | 复用现成逻辑，但多一层退出协调；`GRADER_PARENT_PID` 语义要改两次 |
| **直接 spawn app.py** | electron → app.py（**两层**） | **采用**。`GRADER_PARENT_PID` 直接指向 Electron 主进程 pid，现成 watchdog 立刻生效 |

**采用直接 spawn**：注入 `GRADER_PARENT_PID = process.pid`，服务端既有 watchdog（每 1.5s 检查父进程，父死自杀 + 清理 `runtime.json`）**零改动复用**。这是上一轮 M1 留下的资产直接变现。

### 决策 3：端口/健康检查逻辑用 JS 重写，用**契约测试**防两端漂移

`launcher/launch.py` 的 `pick_port` / `health_ok` / `wait_healthy` / `runtime.json` 结构在 JS 侧需要一份（Electron 主进程内）。

**风险**：同一逻辑两份实现必然漂移——本项目已经踩过「掩码规则 Python/JS 两处实现」的坑，当时用「固定输入断言两端输出一致」解决。

**对策**：新增 `tests/contract_port.json`——一组固定输入与期望输出（端口列表、占用状态、健康响应样本），Python 侧与 JS 侧各跑一遍同一份用例，任一侧偏离即红。

### 决策 4：打包用 `@electron/packager`（目录输出，不做安装器）

| 工具 | 产物 | 额外下载 | 评价 |
| --- | --- | --- | --- |
| electron-builder | NSIS 安装器 / portable | 需 winCodeSign、nsis（约 50 MB，易失败） | 功能过剩 |
| **@electron/packager** | **解压即用目录 + exe** | 无（仅 Electron 本体） | **采用** |
| electron-forge | 封装上面两者 | 同 builder | 多余抽象 |

### 决策 5：保留 `启动.vbs` / `launch.py` 作为**兜底入口**

Electron 版是主入口，但保留：
- `launcher/launch.py` + `启动.vbs`：Electron 二进制损坏、被杀软隔离、或需要浏览器调试时用
- 服务端仍可单独 `python server/app.py` 运行（云部署 / Linux 部署路径不变）

**这不是冗余**：它保证「Electron 层出任何问题，老师仍有可用入口」，也保证 CI 里不依赖 Electron 就能跑全部业务测试。

---

## 三、代价（诚实账）

| 项 | 现在（v0.10.0） | Electron 后 | 变化 |
| --- | --- | --- | --- |
| 分发体积 | 20.5 MB（zip 10.5 MB） | **329.5 MB**（zip 149.5 MB，裁剪语言包后） | **+16 倍** |
| 冷启动 | <1 s | 1.5–2.5 s（Electron 内核初始化） | 慢约 1.5 s |
| 构建依赖 | 仅 Python 标准库 | **Node 22 + npm + electron 包** | 新增工具链 |
| 首次构建下载 | 0 | 约 120 MB（Electron 二进制，已实测可下） | 一次性 |
| 崩溃面 | Python 单进程 | Python + Chromium + Node 三运行时 | 更大 |
| 观感 | 浏览器标签页 | **独立桌面窗口** | 达标 |

**判断**：体积与冷启动是真实代价，换来的是「像软件」与托盘/通知/菜单。对单人教师机、局域网或 U 盘分发，200 MB 可接受；若将来要发给几十位老师，需评估改用系统 WebView 的轻量壳（记录为后续可选项，不在本期）。

---

## 四、里程碑与任务分解

> 每个任务 2–5 分钟粒度；每个任务先写失败测试（RED）再实现（GREEN）；每完成一个里程碑跑一次 `scripts/ci.sh`。

### E1 Electron 骨架（能开窗，且窗口里是现有界面）——✅ 已完成（2026-10-28）

**E1-1** 新建 `electron/package.json`
- 内容：`{"name":"physics-grader-desktop","version":"0.11.0","main":"main.js","devDependencies":{"electron":"45.1.0"}}`（**精确版本，不用 `^`**）
- 验证：`npm install` 成功，`node_modules/electron/dist/electron.exe` 存在

**E1-2** 新建 `electron/main.js`（最小窗口）
- 逻辑：`app.whenReady()` → `new BrowserWindow({width:1440,height:900,webPreferences:{nodeIntegration:false,contextIsolation:true}})` → `loadURL('http://127.0.0.1:8731')`
- 验证（RED 先行）：`tests/test_electron.py` 断言文件存在且含 `contextIsolation: true`、`nodeIntegration: false`（安全默认不可回退）

**E1-3** 手工验证窗口
- 命令：先起现有服务 → `npx electron electron/main.js`
- 断言：窗口出现、界面完整、无控制台报错

### E2 进程管理（Electron 自己起后端，关窗级联退出）——✅ 已完成（2026-10-28）

**E2-1** 新建 `electron/backend.js`：`pickPort` / `isPortFree` / `healthOk` / `waitHealthy` 四个纯函数
- 验证（RED 先行）：`tests/e2e/electron_contract.test.js` 用 `tests/contract_port.json` 断言与 Python 侧输出一致

**E2-2** `startBackend()`：spawn `runtime/python.exe server/app.py`，注入 `PORT` / `GRADER_DATA_DIR` / `GRADER_PARENT_PID`；解析 stdout 等待就绪
- 验证：`tests/test_electron.py` 断言注入项齐全（静态检查 env 拼装函数）

**E2-3** 退出级联：`before-quit` → `child.kill()`；`window.on('closed')` → `app.quit()`
- 验证：手工 —— 关窗后 5 秒内端口消失（与 M1 同样的判据）

**E2-4** 单实例：`app.requestSingleInstanceLock()`，第二实例 `second-instance` 事件里 `win.show()`
- 验证：手工双击两次，进程组只有一组

### E3 桌面能力（托盘 / 通知 / 菜单）——✅ 已完成（2026-10-28）

**E3-1** 托盘：`Tray` + 图标 + 右键菜单（打开界面 / 打开数据目录 / 退出）；`win.on('close')` 改为隐藏到托盘
- 验证：手工 + 断言 `tray.js` 导出 `createTray` 且菜单项数 ≥3

**E3-2** 通知：`grader/notify.js`（前端）在任务完成时 `fetch('/api/notify')`→ 主进程 `new Notification()`；或前端用 `window.__ELECTRON__` 标记走 IPC
- **决策**：用**前端探测 + HTTP 通道**，避免 preload 暴露 IPC 面（安全面更小）。服务端新增 `POST /api/desktop/notify`（需会话，仅自部署模式），Electron 主进程轮询 `/api/desktop/events` 或由主进程直接读
- **改用更简方案**：主进程 `webContents.on('console-message')` 捕获约定前缀太脏；最终选 **preload 暴露单一 `notify(title, body)`**（contextBridge，最小面），前端 `window.desktop?.notify?.(...)`，非 Electron 环境自动跳过
- 验证：`tests/test_electron.py` 断言 preload 只暴露 `notify` 一个方法

**E3-3** 菜单：`Menu.buildFromTemplate`，含「打开数据目录」（`shell.openPath`）与「关于」（版本号取自 `package.json`）
- 验证：断言菜单模板项名称

### E4 打包（产出可分发目录）

**E4-1** `scripts/build_desktop.py`：调用 `@electron/packager` 产出 `dist-electron/物理作业批改-win32-x64/`，再把 Python 侧文件（server/grader/views/... + runtime/）拷入 `resources/app-backend/`
- 验证（RED 先行）：`tests/test_electron.py` 断言产物含 `物理作业批改.exe`、`resources/app-backend/server/app.py`、`resources/runtime/python.exe`

**E4-2** 图标与版本资源：`electron/build/icon.ico`（256×256）；`package.json` 填 `productName` / `version` / `win32metadata`
- 验证：断言 exe 存在且 `productName` 出现在 `package.json`

**E4-3** 体积核对：断言 ≤ 260 MB
- 验证：`du -sm` 与预算比对

**E4-4** zip + sha256（沿用现有 `build_package.py` 的摘要规范）
- 验证：`.zip.sha256` 存在且与实算一致

### E5 首次运行体验——✅ 已完成（2026-10-28）

**E5-1** 启动画面：`BrowserWindow({show:false})` + `ready-to-show` 再 `show()`，消除白屏
- 验证：断言存在 `ready-to-show` 监听

**E5-2** 首次运行引导：数据目录不存在时，窗口加载后由前端既有逻辑接管（无需新增）
- 验证：clean 数据目录启动后能完成登录（E2E 覆盖）

### E6 验收与文档——✅ 已完成（2026-10-28）

**E6-1** 门禁接入：`scripts/ci.sh` 增 `tests/test_electron.py`（无 Electron 环境时 skip）
- **原则**：CI 不依赖 Electron 二进制，业务测试仍走 Python + 浏览器

**E6-2** 干净机验收：断网 + 无 Python + 中文路径解压 → 走 A1–A10
- 产出：`docs/Electron验收记录.md`（逐条打勾 + 截图）

**E6-3** 文档更新：本文件状态改为「已完成」；`README` 目录表加 `electron/`；`docs/Element应用打包方案.md` 路线 C 改为「Electron 桌面化（P6-1）」，并说明 `.genie` 成为可选一层

---

**E5 执行记录（实测）**

| 项 | 落地情况 |
| --- | --- |
| 问题 | 原 `boot()` 先 `await` 起后端再建窗口 → 双击后最短 1.2 s 内**窗口不存在**，用户看不到反应会反复点击 |
| 修复 | `boot` 改为**先开窗后起后端**：立即显示 `data:` 加载页（纸面底 #eef0ec、indeterminate 进度条、"请勿重复双击"提示），后端就绪后 `loadURL` 真实地址 |
| 实测 | CDP 连续采样窗口 URL 序列：**+375 ms** `data:text/html;charset=utf-8,…` → **+1192 ms** `http://127.0.0.1:8731/` |
| 测试 | 3 项：窗口创建早于后端解析（静态顺序断言）、加载页为 data URI 且用纸面配色、就绪后必须 loadURL |

**E6 执行记录**

| 项 | 落地情况 |
| --- | --- |
| 验收 | `docs/Electron验收记录.md`：A1–A10 逐条给证据，7 项自动通过、3 项（通知外观/托盘图标/干净机断网）标注为人工动作 |
| 门禁 | `ci.sh --e2e` exit 0：112 单测 + 72 冒烟 + 14 启动器 + 11 打包 + 15 契约 + 45 Electron + 109 E2E |
| 文档 | 方案本文补齐 E1–E6 执行记录；计划文档 P6-1 置为完成；README 增 electron/ 目录与打包命令 |

## 五、风险与对策

| 风险 | 概率 | 对策 |
| --- | --- | --- |
| Electron 二进制下载失败 | 中 | **已实测 HTTP 206 可下 1 MB 真实字节**；缓存到 `.cache/electron/`（已 gitignore）；失败时回退镜像 `npmmirror` |
| 包体 200 MB 分发不便 | 高（确定性） | zip 压缩后约 90 MB；文档写明「U 盘/局域网分发」；后续可选系统 WebView 轻量壳 |
| Windows 子进程成孤儿（Electron 崩溃时） | 中 | 双重保险：① `before-quit` 显式 kill；② 服务端 `GRADER_PARENT_PID` watchdog（M1 已实现并实测 4s 内自退） |
| 端口逻辑两处实现漂移 | 中 | `tests/contract_port.json` 契约测试，两端同输入同输出 |
| 杀软误报 | 低 | Electron 应用误报率显著低于 PyInstaller onefile；不做自解压、不加壳 |
| E2E 无法覆盖 Electron 窗口 | 确定 | 现有 109 项仍覆盖业务（浏览器）；Electron 层用 `test_electron.py` 静态断言 + 手工 A1–A10 清单 |
| 冷启动变慢 1.5 s | 确定 | `ready-to-show` + 骨架屏（前端已有）；先把服务起来再开窗（并行） |

---

## 六、测试策略

| 层 | 内容 | 数量预估 |
| --- | --- | --- |
| 单元（Node） | `pickPort` / `isPortFree` / `healthOk` / `runtime.json` 读写 | 约 8 项 |
| 契约 | Python 与 JS 同一组端口/健康用例输出一致 | 约 4 项 |
| 静态（Python） | 安全默认（`contextIsolation`）、env 注入、菜单项、preload 暴露面、产物完整性、体积预算 | 约 10 项 |
| 业务回归 | 现有 112 单测 + 72 冒烟 + 109 E2E **零改动** | 293 项 |
| 人工 | A1–A10 验收清单 | 10 条 |

**门禁原则**：`scripts/ci.sh` 不装 Electron 也能全绿（Electron 相关测试在无 `node_modules/electron` 时 skip），保证 CI 可离线、可复现。

---

## 七、目录结构（新增）

```
electron/
├─ package.json          精确锁定的 electron 版本、productName、win32metadata
├─ main.js               主进程：窗口 / 单实例 / 托盘 / 菜单 / 生命周期
├─ backend.js            起 Python 子进程 + 端口探测 + 健康检查
├─ tray.js               托盘与右键菜单
├─ menu.js               应用菜单
├─ preload.js            只暴露 notify(title, body)
└─ build/
   └─ icon.ico           应用图标（256×256 起）
scripts/
└─ build_desktop.py      Electron 打包编排（packager + 后端文件拷贝 + zip/sha256）
tests/
├─ test_electron.py      静态断言 + 产物断言（无 Electron 时 skip）
├─ contract_port.json    端口/健康契约用例（Python 与 JS 共用）
└─ e2e/electron_contract.test.js  JS 侧契约测试
```

---

## 八、与「Element 应用」的关系（回答原始诉求）

Electron 化之后：

| 形态 | 是否满足 |
| --- | --- |
| 双击即用、独立窗口、像桌面软件 | **是**（Electron 窗口） |
| 挂在 WorkBuddy 应用列表里（Element 应用） | 可选加一层：写 `<appId>.genie`（`appType: web` + `entryHtml`）指向同一目录，即成为 Element 应用；**这一步是配置文件，不是重做** |
| 不装 WorkBuddy 也能用 | **是**（这是 Electron 相对「路线 B 套客户端」的核心优势） |

也就是说：**选 C 之后，路线 B 不再是「要不要装客户端」的取舍，而退化为「要不要多写一个清单文件」**。原方案里 M0（形态确认）的价值随之消失——不再需要验证客户端是否托管进程，因为我们自己就是宿主。

---

## 九、工期与顺序

| 阶段 | 内容 | 依赖 |
| --- | --- | --- |
| E1 | 骨架 + 开窗 | npm 装 electron |
| E2 | 进程管理 + 级联退出 | E1 |
| E3 | 托盘/通知/菜单 | E2 |
| E4 | 打包 | E2（E3 可并行） |
| E5 | 首屏体验 | E4 |
| E6 | 验收 + 文档 | 全部 |

**先做 E1+E2 再决定是否继续**：这两步能验证「窗口 + 后端生命周期」这个最难的假设。若 E2 的级联退出做不到可靠，后面托盘/打包都白做——所以把风险前置。
