# 物理作业批改 · Web 应用（physics-grader-web）

> 响应式 Web 批改工作台：**拍照上传 → 答案匹配闸门 → AI 判分 → 人工复核 → 全班统计 → 学情报告**。
> 替代原本地三段式（app.py + index.html + 桌面智能体判分），手机/电脑浏览器通用。

## 建设基线

设计文档（需求输入，先读它）：`../批改Web应用设计文档.html`（**v1.1 为本仓库建设基线**，含痛点分析、M1–M8 模块、F1–F6 流程、四表数据模型、P0–P3 优先级）。

## 双模式架构（一段话）

- **云模式（主）**：瘦前端 SPA + WorkBuddy 云 SDK 浏览器直连 + **浏览器端判分 worker**（页面内并发池，默认并发 3，判分中保持页面打开，刷新/重开按已完成学生续判）。免密钥多模态 LLM 仅限浏览器直连（平台禁 BFF 代理），故判分承载在浏览器端。
- **自部署模式**：同一前端 + 单端口 Python 服务（`server/`，标准库路线），Db=SQLite/JSON、Storage=本地目录、Auth=口令 cookie、Llm=`/api/llm` 代理持自备 Key（OpenAI 兼容流式）。判分 worker 为同一份代码，仅切换适配器。
- 切换方式：`config.js` 单文件 `MODE = 'cloud' | 'selfhost'` + 对应 endpoint/key。

## 目录规划（P0 已填充）

| 路径 | 用途 |
| --- | --- |
| `index.html` | 单页应用入口（无构建，含登录/上传向导/任务列表/任务详情四视图） |
| `app.js` | 应用主控：向导、压缩旋转、并行上传、任务管线、闸门/判分编排、登录与启动（视图已拆至 `views/`，993 行） |
| `config.js` | 模式判定（按域名自动：`.app.workbuddy.host` → cloud，其余 → selfhost；可 `?mode=` 强制）+ 各适配器配置 |
| `config/publicConfig.js` | 云模式真值（endpoint/publishableKey 等，已 ignore；模板见 `publicConfig.example.js`） |
| `adapters/` | `index.js` 惰性入口 + `cloud.js`（SDK 直连）+ `local.js`（fetch 本地服务） |
| `grader/` | 判分纯逻辑：`format`（班级键）/ `stats`（统计口径+含缺交汇总）/ `validate`（输出校验）/ `prompt`（口径模板）/ `worker`（并发池+续判，每生完成即落库）/ `grading`（判分引擎）/ `gating`（答案匹配闸门）/ `progress`（进度落库与刷新恢复）/ `roster`（名册解析与缺交候选）/ `review`（人工复核与定稿，P1-5）/ `report`（学情报告与导出：概览/逐题错误率/薄弱学生/文本·CSV，P2-1）/ `settings`（设置校验·合并·掩码，P4-1） |
| `ui/` | 界面纯函数：`thumb.js`（缩略图旋转/宽高比补偿）、`qr.js`（二维码 SVG，自绘可单测）、`clipboard.js`（复制，含被拒后降级）、`lightbox.js`（图片放大查看，复核姓名图 / 学生答卷 / 标准答案图共用，同组可左右切换）、`qrcode-generator.js`（vendored MIT 库，离线可用） |
| `styles/` | `app.css`：设计令牌（颜色/字阶/间距/圆角/动效）+ 组件样式（工业实用方向，详见 `docs/视觉规范.md`） |
| `views/` | 视图模块（P2-2 从 app.js 拆出，`init(host)` 显式注入依赖）：`absent`（名册与缺交）/ `review`（人工复核与定稿）/ `report`（学情报告与导出）/ `settings`（设置：LLM 凭据与判分参数） |
| `server/` | 自部署模式 Python 单端口服务（stdlib 零依赖） |
| `tests/` | `run_all.js`（node 纯逻辑单测）+ `smoke_server.py`（服务端到端冒烟）+ `e2e/`（Playwright 全链路，含 mock LLM 与夹具生成） |
| `electron/` | Electron 桌面壳（P6-1）：`main.js`（窗口/单实例/生命周期）、`backend.js`（起后端/端口/健康，与 launcher 同契约）、`tray.js`、`menu.js`、`preload.js`（只暴露 notify）、`pack.js`（packager 封装）、`assets/`+`build/`（图标） |
| `launcher/` | `launch.py`（双击启动器：选端口/探活/运行态/守护）、`launch.vbs`（Windows 无黑窗入口）——打包用，P5-1 |
| `scripts/` | `ci.sh` / `ci.cmd`（提交前门禁）、`e2e.sh`（一键起 mock + 服务 + 浏览器测试）、`build_package.py`（产出可双击的分发目录 + 包清单 + zip） |
| `docs/` | 工程文档：`项目架构分析与工作计划.md`、`部署与运维.md`、`技术决策记录.md`（ADR）、`视觉规范.md`、`Element应用打包方案.md`、`Electron桌面化方案.md` |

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

**自部署模式（默认，本地/局域网/学校服务器）**：

```bash
cd physics-grader-web
GRADER_PASSWORD=你的口令 python server/app.py        # 默认 0.0.0.0:8731
# 带 LLM（判分用，P1 接入）：
GRADER_PASSWORD=x OPENAI_BASE=https://api.openai.com/v1 OPENAI_API_KEY=sk-... python server/app.py
```

浏览器打开 `http://<服务器IP>:8731`（手机与电脑同一界面；上传走客户端压缩+并行直传）。

**云模式（发布后）**：模式自动判定（hostname 以 `.app.workbuddy.host` 结尾即 cloud），无需手改；
确保 `config/publicConfig.js` 为激活真值；上线用 sites 发布并复用云 applicationId（Origin 精确匹配，否则云登录失效）。详见 `docs/部署与运维.md`。

## 编译为可执行文件（Windows）

把源码编译成「双击就能跑、目标机不用装 Python」的桌面程序。两种产物，按需选一种：

| 产物 | 体积 | 形态 | 适合 |
| --- | --- | --- | --- |
| **安装包**（推荐分发） | 100 MB | `安装包.exe`，向导式安装 + 桌面快捷方式 + 卸载入口 | 发给其他老师，双击装完就能用 |
| **Electron 桌面版** | 330 MB / zip 150 MB | `物理作业批改.exe`，独立窗口 + 托盘 + 原生菜单 | 免安装绿色版、U 盘随身带 |
| 便携包 | 20 MB / zip 10 MB | `启动.vbs` + 便携 Python，界面开在浏览器 | 机器老旧、只要最小体积；Electron 层故障时的兜底 |

### 1. 准备构建环境（只需一次）

**依赖版本总表**——精确版本以代码里的常量与 lock 文件为准，升级依赖时同步修改常量和本表：

| 依赖 | 版本 | 版本来源 | 用途与约束 |
| --- | --- | --- | --- |
| Python（后端 + 打包脚本） | 开发 **3.13+**；产物内置 **3.13.12**（`python-3.13.12-embed-amd64.zip`） | `scripts/build_package.py` 的 `RUNTIME_VERSION` / `RUNTIME_SHA256` | 后端只用标准库，无需 pip 安装；Py3.13 已移除 `cgi`（标准库模块），multipart 为手写解析 |
| Node.js | **>= 22.12.0**（本机实测 22.22.2） | `scripts/build_desktop.py` 的 `MIN_NODE` | 仅 Electron 桌面版打包需要；`@electron/packager` 是 ESM（ES 模块），Node 18/20 会报 `ERR_REQUIRE_ESM`；脚本自动探测够新的 Node，也可用 `NODE` 环境变量指定 |
| npm / lockfile | 随 Node 22 提供；`lockfileVersion = 3` | `electron/package-lock.json` | 在 `electron/` 下执行 `npm install` |
| Electron | **45.1.0**（精确锁定，不用 `^` / `~`） | `electron/package.json` + 锁文件 | 桌面壳内核，版本浮动会导致不同机器内核不一致 |
| @electron/packager | 声明 `^20.3.0`，锁文件锁定 **20.3.0** | 同上 | ESM 包，`engines` 要求 `node >= 22.12.0` |
| Playwright + Chromium | **未锁定**（按需安装） | `tests/e2e/README.md` | 仅 `ci.sh --e2e` 需要：`npm i playwright && npx playwright install chromium`；不进入产物 |
| 云 SDK（仅云模式） | `@tencent-ai/workbuddy-cloud-sdk@dev`（jsDelivr CDN） | `index.html` | 自部署模式不加载；`dev` 是浮动 tag，正式发布前建议锁定具体版本 |
| qrcode-generator | vendored 源码（MIT，上游未提供版本号） | `ui/qrcode-generator.js` | 本地文件，离线可用，无 CDN 依赖 |

前端与后端运行时**零第三方依赖**：浏览器端只用原生 JS/CSS，Python 后端只用标准库。上表中除 Electron 壳外，其余依赖只出现在构建或可选测试环节。首次构建需联网下载 Electron 运行时（约 120 MB）与官方便携 Python（约 11 MB），之后走本地缓存。

```bash
# Electron 桌面版先装构建依赖（只装在 electron/ 下，不进产物）
cd electron
npm install

# 国内网络建议加镜像，否则 Electron 二进制经常下不动
export ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
```

### 2. 编译

回到仓库根执行（Git Bash 或 Windows 终端均可）：

```bash
# ① Electron 桌面版（推荐）：exe + 便携 Python，目标机免装任何依赖
python scripts/build_desktop.py --out dist-exe --zip

# 本机没有便携 Python 缓存时，首次加 --download-runtime（自动下载并按固定 sha256 校验）
python scripts/build_desktop.py --out dist-exe --download-runtime --zip

# ② 便携包（轻量兜底）
python scripts/build_package.py --download-runtime --zip
```

产物结构（Electron 版）：

```
dist-exe/物理作业批改-win32-x64/
├── 物理作业批改.exe          ← 双击启动
├── resources/app.asar        Electron 壳（窗口/托盘/菜单）
├── resources/app-backend/    后端源码（server / grader / views / styles …）
├── resources/runtime/        便携 Python（目标机无需安装）
├── locales/                  仅保留 zh-CN 与 en-US（裁掉 53 个语言包省 47.7 MB）
└── 使用说明.txt
```

同时生成 `.zip` 与 `.sha256`（分发校验用）、`build-desktop.json`（逐文件 sha256、体积、版本）。

**构建期常见问题**

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `node_modules/electron/dist` 为空 | 二进制下载被跳过（网络或脚本限制） | `node node_modules/electron/install.js`，并设 `ELECTRON_MIRROR` |
| 停在「裁剪语言包」 | 运行环境限制了批量删除 | 脚本已改为移动到 `locales-pruned/`；仍失败则先清空该目录再重试 |
| 重复打包同一目录报错 | 目标目录被占用或不允许覆盖 | 换一个 `--out` 目录再打包 |

### 3. 编译后如何运行

1. 解压 `物理作业批改-win32-x64.zip`（或直接用 `dist-exe/物理作业批改-win32-x64/`）
2. 双击 **`物理作业批改.exe`**
3. 首次会先显示「正在启动本地服务…」约 1–2 秒，随后自动进入登录页

启动后这些动作自动完成，不需要手工配置：

- 从 8731 起自动挑一个空闲端口
- 拉起包内 Python 后端，数据写入 `%APPDATA%\物理作业批改`
- 窗口载入 `http://127.0.0.1:<端口>`；关窗即退出，后端随之结束，不留孤儿进程

**首次登录口令**：为出厂默认值，启动后进入「设置 → 登录口令」即可看到当前口令并一键复制，**建议第一件事就改成自己的**。

> 仍是出厂口令时，「局域网访问」开关会被拦下并要求先改口令——默认口令写在安装包里等于公开，用它开放局域网等于同网段任何人都能进。改完口令、勾选开关、重启应用后，页面底部会出现可复制的局域网地址与二维码。

### 4. 首次使用流程

| 步骤 | 操作 |
| --- | --- |
| ① 配置判分模型 | 设置 → 填 LLM 端点、API Key、模型 ID → 保存（立即生效，无需重启） |
| ② 建任务 | 新建批改任务 → 填班级与第几次作业 → 上传标准答案图 |
| ③ 传作业 | 上传学生作业照片（姓名图可选）；手机可扫页面底部二维码直接拍 |
| ④ 校验答案 | 「校验答案」：模型核对题号/答案/分值是否自洽，不通过会列出证据 |
| ⑤ 判分 | 「开始判分」，逐生并发；中途关闭或断电，重入后可续判 |
| ⑥ 复核 | 只挑低置信度的看：改分、确认姓名、无明细时手工录分；核对缺交名单 |
| ⑦ 定稿 | 「定稿」写入班级统计（缺交按 0 分计入分母，避免平均分虚高） |
| ⑧ 报告 | 「学情报告」看逐题错误率与薄弱学生，可复制文本、导出 CSV 或直接打印 |

### 5. 数据位置与备份

| 项 | 位置 |
| --- | --- |
| 数据库 / 作业图片 / 接口配置 | `%APPDATA%\物理作业批改`（设置页「数据与备份」可复制路径） |
| 程序本体 | 解压目录 |

**备份** = 复制整个数据目录；**升级** = 覆盖程序目录即可，数据在程序目录之外不受影响。

### 6. 卸载

用安装包装的：开始菜单或「设置 → 应用」里点「卸载」，或直接运行安装目录下的 `Uninstall 物理作业批改.exe`。
绿色版（zip）：删除程序目录即可。

两种方式都不会删数据。彻底清除：再手动删除 `%APPDATA%\物理作业批改`。

## 打成安装程序（安装包 .exe）

把上一步的应用目录再封一层 NSIS 安装包，用户双击即进向导，装完桌面出现图标。

```bash
python scripts/build_installer.py --reuse     # 复用已有应用目录，只打安装包（约 1 分钟）
python scripts/build_installer.py             # 应用目录也重打一遍，再打安装包（约 5 分钟）
python scripts/build_installer.py --version 0.14.0   # 覆盖版本号（默认取 electron/package.json）
```

产物：

```
dist-installer/
├── 物理作业批改-<版本>-安装包.exe          双击进向导（约 100 MB）
├── 物理作业批改-<版本>-安装包.exe.sha256   分发校验用
└── build-installer.json                    体积/哈希/来源目录
```

安装包只是**一层封装**：里面的程序和绿色版逐字节一致，打包逻辑仍由 `scripts/build_desktop.py` 负责，本脚本用 `electron-builder --prepackaged` 复用其产物，不重复实现。

### 用户看到的安装流程

| 步骤 | 界面 |
| --- | --- |
| ① 双击安装包 | 中文欢迎页（显示版本号与安装位置） |
| ② 选安装目录 | 默认 `%LOCALAPPDATA%\Programs\physics-grader-desktop`，可改；按用户安装，不弹 UAC |
| ③ 安装 | 解压约 8 秒，进度条 |
| ④ 完成 | 勾选「运行」后直接启动；桌面与开始菜单已生成「物理作业批改」图标 |

装完点桌面图标即可启动，后续行为与绿色版完全一致（自动挑端口、拉起包内 Python、关窗即退出）。

### 安装包的固定约定

| 项 | 值 | 为什么 |
| --- | --- | --- |
| 安装形态 | 向导式，按用户安装 | 不写系统目录、不弹 UAC，学校电脑常用受限账号也能装 |
| 桌面快捷方式 | 强制创建（`always`） | 用户取消勾选也会生成，避免「装完找不到程序」 |
| 卸载数据 | 保留 `%APPDATA%\物理作业批改` | 卸载程序不该带走学情数据 |
| 签名 | 无代码签名 | 未购证书；首次运行 Windows 可能提示「未知发布者」，选「仍要运行」 |

### 安装包常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `未找到 electron-builder` | 未装构建依赖 | `cd electron && npm install` |
| 卡在 `downloading nsis-3.0.4.1` | 直连 GitHub 失败 | 脚本默认走 `npmmirror` 镜像；仍失败则手动设 `ELECTRON_BUILDER_BINARIES_MIRROR` |
| `应用目录不完整` | 应用目录缺 exe / app.asar / 后端 / 运行时 | 去掉 `--reuse` 重打一次应用目录 |
| 装完桌面没有图标 | 被系统策略拦截创建快捷方式 | 开始菜单仍有入口；或从安装目录手动发送快捷方式到桌面 |
| 卸载后残留一个空文件夹 | 卸载器 exe 当时仍在占目录，Windows 只让删文件不让删目录；系统释放句柄后自行消失 | 无功能影响，可直接删除 |

### 本机实测记录（0.13.3）

| 项 | 结果 |
| --- | --- |
| 安装包体积 / sha256 | 100.46 MB / 见 `.sha256` 文件 |
| 静默安装耗时 | 8.2 s，退出码 0 |
| 安装后文件 | exe（版本号 0.13.3）+ `resources/app.asar` + 后端 + 便携 Python 全部就位 |
| 桌面快捷方式 | 已生成，目标 = `%LOCALAPPDATA%\Programs\physics-grader-desktop\物理作业批改.exe` |
| 从图标启动 | 窗口标题「物理作业批改 · Web 工作台」，后端监听 8731，关窗后进程与后端均退出（无孤儿进程） |
| 卸载 | 桌面/开始菜单快捷方式与注册表项清除，数据目录 15.15 MB 完整保留 |

## 测试

```bash
./scripts/ci.sh                # 提交前门禁：语法检查 + 单测 + 冒烟（约 10s，零依赖）
./scripts/ci.sh --e2e          # 追加真实浏览器全链路（需 playwright + chromium，约 60s）
./scripts/e2e.sh               # 单独跑 E2E：自动起 mock LLM + 真实服务 + 夹具，跑完清理

node tests/run_all.js          # 纯逻辑单测（当前 133 项：统计口径/校验/并发池/重试/续判/判分引擎/闸门/进度/名册缺交/复核定稿/学情报告/设置校验/二维码/剪贴板/视图契约/缩略图/脚本图）
python tests/test_launcher.py  # 启动器（当前 11 项：端口/探活/运行态/复用/端到端启停）
python tests/test_package.py   # 打包（当前 11 项：完整性/边界/清单 sha256/幂等/体积/zip/便携运行时）
node tests/electron_contract.js # Electron 契约（当前 15 项：端口/健康/数据目录/env，与 Python 同规格）
python tests/test_electron.py  # Electron 静态契约（当前 45 项：安全默认/进程/托盘/打包/首屏；无产物时部分跳过）
python tests/test_gitignore.py # 忽略规则（当前 4 项：数据/凭据/产物必须被忽略、源码不得被误忽略、已跟踪清单无敏感文件、无真实 Key 形态）
python tests/test_lan.py      # 局域网访问与口令（当前 9 项：开关/改口令/哈希存储/默认口令拦截/口令状态回显规则）
python tests/smoke_server.py   # 服务端冒烟（当前 79 项：会话/任务/上传/中文路径/名册/进度/脚本与样式表可伺服/静态边界/设置接口/401）
node tests/e2e/ui_flow.js      # 浏览器全链路（当前 115 项，需先起服务与 mock，见 tests/e2e/README.md）
```

编译成可执行文件的完整步骤（环境准备 → 打包 → 运行 → 首次使用 → 备份与卸载）见上一节「编译为可执行文件（Windows）」。

**提交前必须 `./scripts/ci.sh` 全绿**；改动涉及前端交互、脚本图或静态资源时，再跑一次 `--e2e`。

两条命令预期全绿、退出码 0；统计口径回归基线为 `.workbuddy/skills/grading-dir-grader/scripts/grade_results.py`。

## 当前状态

- P0 已完成（tag `v0.1.0`）：云服务激活 + 四表 RLS、适配层、自部署服务、M1 上传向导、纯逻辑单测 + 冒烟。
- P1-1 已合并（tag `v0.2.0`）：M4 判分引擎与 UI（`grader/grading.js`、任务详情「开始判分」、并发 3/重试/断点续判/逐生落库），含本地全链路测试暴露的 5 个缺陷修复与 2 个交互缺陷修复。
- P1-2 已合并（tag `v0.3.0`）：M3 答案匹配闸门——`grader/gating.js` 前/中/后抽样比对，结果写 `task.progress.gate`，状态流转 `matching → ready / matching_failed`；详情页「校验答案」+ 证据表；闸门未过时「开始判分」弹确认框（可强制继续）；判分自动前置闸门。
- P1-3 已合并（tag `v0.4.0`）：进度实时化——`grader/progress.js` 串行化写入器（在途合并，防旧值覆盖），逐生写 `task.progress.grading`（续判基准计入已完成）；刷新后自动恢复进度条并提示可继续；列表显示「判分中 x/y」、3s 静默轮询；判分中状态徽标/阶段条/学生卡片逐生实时更新。
- P1-4 已合并（tag `v0.5.0`）：M2 名册与缺交——名册视图（一行一名，粘贴即录）与 `grader/roster.js`；「缺交确认」勾选弹窗 + 判分前自动核对；缺交按 0 分计入全班正确率（`stats.summaryFromRows`）；结果落 `task.progress.absent`。
- P1-5 已合并（tag `v0.6.0`）：M5 人工复核——`grader/review.js` 复核原因判定（判分失败/异常/姓名待确认/缺姓名/分数不一致）、逐题改分（重算总分与对错）、姓名确认、无明细时手工录分；「定稿并写入班级统计」写 `class_summary`（含缺交人数、未判人数、定稿时间）。
- P2-1 已合并（tag `v0.7.0`）：班级学情报告——`grader/report.js` 生成概览（正确率/均分/及格率/人数构成）、逐题错误率（按错误率降序 + 重讲/关注/通过处置）、薄弱学生（<60% 带失分题号）、常见错误、缺交名单；详情页「学情报告」；导出为文本（复制）、逐题 CSV、成绩 CSV（均带 BOM，Excel 直开）与打印。
- P2-2 已完成（tag `v0.8.0`）：工程质量补课——`scripts/ci.sh`（语法+单测+冒烟，`--e2e` 可选）、`scripts/e2e.sh`（一键编排）、E2E 资产入库（`tests/e2e/` 主测试 + mock LLM + 夹具生成，此前写在临时目录被清理两次）、`docs/部署与运维.md` 与 `docs/技术决策记录.md`（10 条 ADR）、`app.js` 1438→993 行（名册/复核/报告拆到 `views/`，`init(host)` 注入依赖）；静态资源改为「扩展名放行 + 敏感目录拒绝」，终结「新增前端目录就 404」。
- P3-1 已完成（tag `v0.9.0`）：视觉升级——工业实用方向，`styles/app.css` 集中设计令牌 + 组件样式；纸面网格底、单强调色（朱红只用于批改痕）、3px 近方形圆角、等宽读数、报告卡 01–06 序号；8 态齐全（含骨架屏与空态）；E2E 新增 10 项设计断言防止回退；规范见 `docs/视觉规范.md`。
- P4-1 已完成（tag `v0.10.0`）：设置页——顶栏「设置」入口；可修改 LLM 端点 / API Key / 模型 ID 与判分参数（并发·重试·退避）；凭据存服务端 `data/settings.json`（0600），网页与接口只回显掩码；保存后立即生效，无需重启；设置文件优先于环境变量。
- P6-1 已完成（tag `v0.11.0`）：Electron 桌面版——独立窗口/托盘/原生菜单/启动加载页，Electron 只做壳、界面仍由 Python 伺服（前端零改动，109 项 E2E 全绿）；包 329.5MB（zip 149.5MB），内置便携 Python，目标机免装；验收见 `docs/Electron验收记录.md`。
- P7-1 已完成（tag `v0.12.0`）：页面底部显示局域网访问地址，支持一键复制与二维码扫码打开；局域网访问默认关闭，开启前必须先自定义登录口令（出厂默认口令写在源码里等于公开），改监听地址需重启应用生效。
- 原计划（P0–P3）已全部完成。后续可选：真实 Key 跑一个班验证判分准确度、同班多次作业趋势对比、学生名单 Excel 导入。
- 已知边界：云模式登录/判分需发布后 HTTPS 域名验证（平台 Origin 限制，非缺陷）；判分中页面需保持打开（断点续判兜底）；中文路径上传依赖服务端 `SAFE_PATH_RE` 已放行 Unicode（冒烟有回归用例）；闸门按 3 人抽样，样本数可通过 `runGate({sampleSize})` 调整；缺交名单为姓名文本匹配，重名或改名需在名册页修正；定稿只统计已判学生，未判学生单独提示不计入；学情报告不落库，每次按当前数据实时生成（导出为 UTF-8 BOM CSV，Excel 双击不乱码）。
