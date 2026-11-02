/**
 * electron/backend.js — Python 后端进程管理（P6-1 E2）
 *
 * 与 launcher/launch.py 是同一套规则的 JS 实现。**两份实现必然漂移**，
 * 所以判定语义由 tests/contract_port.json 单点定义，两端各跑一遍同一份期望值。
 *
 * 与 launcher 的一处刻意差异：
 *   launcher 需要 `status=starting` 等待逻辑（它没有单实例锁，可能被连点两下）；
 *   Electron 侧由 app.requestSingleInstanceLock() 保证全局只有一个实例，
 *   因此这里不需要 starting 判据——但端口/健康的判定规则必须完全一致。
 */
const fs = require('fs')
const net = require('net')
const http = require('http')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')

const HOST = '127.0.0.1'
const HEALTH_PATH = '/api/session'
const APP_NAME = '物理作业批改'
const DEFAULT_PORT = 8731
const PORT_SCAN = 40
const CONNECT_TIMEOUT = 300

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 仅用 bind 判定端口是否可独占（对应 Python 侧 bind 那一步） */
function bindProbe(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer()
    let settled = false
    const finish = (v) => {
      if (settled) return
      settled = true
      try { srv.close() } catch (e) { /* 已关闭 */ }
      resolve(v)
    }
    srv.once('error', () => finish(false))
    srv.listen({ port: port, host: host, exclusive: true }, () => finish(true))
  })
}

/**
 * 端口是否空闲。
 * 顺序与 Python 一致：先 connect 探测（能连上即被占），连不上再 bind 复核。
 * 只 bind 不 connect 会把"别人正在监听"误判为空闲（Windows 上尤其明显）。
 */
function isPortFree(port, host) {
  host = host || HOST
  return new Promise((resolve) => {
    const probe = net.connect({ port: port, host: host })
    let settled = false
    const done = (v) => {
      if (settled) return
      settled = true
      probe.destroy()
      resolve(v)
    }
    probe.setTimeout(CONNECT_TIMEOUT)
    probe.once('connect', () => done(false))
    probe.once('timeout', () => done(null))
    probe.once('error', () => done(null))
  }).then((v) => (v === null ? bindProbe(port, host) : v))
}

/** 从 startPort 起找首个空闲端口；全部被占则抛错（与 Python 的可读提示一致） */
async function pickPort(startPort, count, host) {
  startPort = startPort || DEFAULT_PORT
  count = count || PORT_SCAN
  const last = startPort + count - 1
  for (let p = startPort; p <= last; p += 1) {
    if (await isPortFree(p, host)) return p
  }
  throw new Error('端口不可用：' + startPort + '~' + last + ' 均被占用，请先关闭占用程序')
}

/** 健康检查：GET /api/session，仅 200 视为就绪（与 Python 的 r.status == 200 一致） */
function healthOk(baseUrl, timeoutMs) {
  timeoutMs = timeoutMs || 1000
  return new Promise((resolve) => {
    if (!baseUrl) return resolve(false)
    let url
    try {
      url = new URL(HEALTH_PATH, baseUrl)
    } catch (e) {
      return resolve(false)
    }
    let settled = false
    const done = (v) => {
      if (settled) return
      settled = true
      resolve(v)
    }
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      res.resume()
      done(res.statusCode === 200)
    })
    req.on('timeout', () => { req.destroy(); done(false) })
    req.on('error', () => done(false))
  })
}

async function waitHealthy(baseUrl, timeoutMs, intervalMs) {
  timeoutMs = timeoutMs || 15000
  intervalMs = intervalMs || 200
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await healthOk(baseUrl)) return true
    await sleep(intervalMs)
  }
  return false
}

/** 展开 ~ 前缀（Python 侧用 os.path.expanduser，Node 没有等价物） */
function expandHome(p) {
  if (!p) return p
  if (p === '~') return os.homedir()
  if (p.indexOf('~/') === 0 || p.indexOf('~\\') === 0) {
    return path.join(os.homedir(), p.slice(2))
  }
  return p
}

/**
 * 数据目录：环境变量 > 平台用户目录。**永远不在安装目录内**（覆盖升级不丢数据）。
 * 规则必须与 launcher.resolve_data_dir 一致，否则启动器版与 Electron 版会各存一份数据。
 */
function resolveDataDir(env) {
  env = env || process.env
  const custom = env.GRADER_DATA_DIR
  if (custom) return path.resolve(expandHome(custom))
  if (process.platform === 'win32') {
    const base = env.APPDATA || os.homedir()
    return path.join(base, APP_NAME)
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', APP_NAME)
  }
  const base = env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share')
  return path.join(base, 'physics-grader')
}

/** 注入给后端的运行参数（与 launcher.build_env 的键完全一致） */
function buildEnv(baseEnv, port, dataDir, parentPid) {
  // 不注入 HOST：监听地址由服务端读设置决定（局域网开关）。
  // 外部显式设置的 HOST 会经 baseEnv 继承，仍可覆盖。
  return Object.assign({}, baseEnv, {
    PORT: String(port),
    GRADER_DATA_DIR: dataDir,
    PYTHONIOENCODING: 'utf-8',
    PYTHONUNBUFFERED: '1',
    GRADER_PARENT_PID: String(parentPid),
  })
}

/** 后端命令行：与 launcher.build_server_cmd 一致（解释器 + server/app.py） */
function buildServerCmd(pythonExe, serverPath) {
  return [pythonExe, serverPath]
}

/**
 * 启动后端并等到就绪。
 * 失败时把日志末尾回传，便于在窗口里直接显示原因（而不是让用户去翻日志文件）。
 */
async function startBackend(opts) {
  const pythonExe = opts.pythonExe
  const serverPath = opts.serverPath
  const appRoot = opts.appRoot
  const dataDir = opts.dataDir
  const parentPid = opts.parentPid || process.pid
  const port = opts.port || (await pickPort(DEFAULT_PORT))
  const baseUrl = 'http://' + HOST + ':' + port + '/'
  const env = buildEnv(process.env, port, dataDir, parentPid)
  const cmd = buildServerCmd(pythonExe, serverPath)

  const child = spawn(cmd[0], cmd.slice(1), {
    cwd: appRoot,
    env: env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })

  if (opts.onLog) {
    child.stdout.on('data', (b) => opts.onLog(String(b)))
    child.stderr.on('data', (b) => opts.onLog(String(b)))
  }

  const ok = await waitHealthy(baseUrl, opts.timeoutMs || 20000, 200)
  if (!ok) {
    try { child.kill() } catch (e) { /* 已退出 */ }
    throw new Error('后端未在超时内就绪：' + baseUrl)
  }
  return { child: child, port: port, url: baseUrl }
}

/**
 * 解析后端文件位置。
 * 打包后：resources/app-backend/（后端代码） + resources/runtime/（便携解释器）
 * 开发时：仓库根（app.js/index.html/server 同级），解释器依次尝试
 *         GRADER_PYTHON > 仓库 runtime/python.exe > PATH 里的 python
 */
function resolvePaths(repoRoot, resourcesPath) {
  const packaged = !!(resourcesPath && fs.existsSync(path.join(resourcesPath, 'app-backend')))
  const backendRoot = packaged ? path.join(resourcesPath, 'app-backend') : repoRoot
  const candidates = [
    path.join(resourcesPath || '', 'runtime', 'python.exe'),
    path.join(repoRoot, 'runtime', 'python.exe'),
    process.env.GRADER_PYTHON || '',
    'python',
  ].filter(Boolean)
  let runtimePython = candidates[candidates.length - 1]
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i]
    if (c === 'python') { runtimePython = c; break }
    if (fs.existsSync(c)) { runtimePython = c; break }
  }
  return {
    packaged: packaged,
    backendRoot: backendRoot,
    serverPath: path.join(backendRoot, 'server', 'app.py'),
    runtimePython: runtimePython,
  }
}

module.exports = {
  APP_NAME: APP_NAME,
  HOST: HOST,
  HEALTH_PATH: HEALTH_PATH,
  DEFAULT_PORT: DEFAULT_PORT,
  PORT_SCAN: PORT_SCAN,
  isPortFree: isPortFree,
  pickPort: pickPort,
  healthOk: healthOk,
  waitHealthy: waitHealthy,
  buildEnv: buildEnv,
  resolveDataDir: resolveDataDir,
  buildServerCmd: buildServerCmd,
  startBackend: startBackend,
  resolvePaths: resolvePaths,
}
