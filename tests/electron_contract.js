#!/usr/bin/env node
/**
 * tests/electron_contract.js — JS 侧契约测试（P6-1 E2）
 *
 * 与 Python 侧（tests/test_electron.py :: ContractTest）跑同一份 tests/contract_port.json。
 * 不依赖 Electron 二进制：backend.js 只用到 node 内置模块，因此 CI 可直接跑。
 *
 * 运行：node tests/electron_contract.js   （预期：全部通过，退出码 0）
 */
const path = require('path')
const net = require('net')
const http = require('http')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '..')
const B = require(path.join(ROOT, 'electron', 'backend.js'))
const CONTRACT = require(path.join(ROOT, 'tests', 'contract_port.json'))

let passed = 0
let failed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log('  ok  ' + name)
  } catch (e) {
    failed += 1
    failures.push(name + ' → ' + e.message)
    console.log('  FAIL ' + name + ' → ' + e.message)
  }
}

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.listen(0, CONTRACT.host, () => {
      const p = srv.address().port
      srv.close(() => resolve(p))
    })
  })
}

function listenNet(port) {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.listen(port, CONTRACT.host, () => resolve(srv))
  })
}

/** 起一个只返回指定状态码的 HTTP 服务 */
function listenHttp(port, statusCode) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(statusCode)
      res.end('{}')
    })
    srv.listen(port, CONTRACT.host, () => resolve(srv))
  })
}

/** 只 accept 不响应：TCP 可连但 HTTP 超时 */
function listenSilent(port) {
  return new Promise((resolve) => {
    const srv = net.createServer(() => { /* 故意不写响应 */ })
    srv.listen(port, CONTRACT.host, () => resolve(srv))
  })
}

/**
 * 关闭监听并强制断开残留连接。
 * 只调 srv.close() 在"有人连上但没走完 HTTP"时不会回调（Node 要求所有连接先断），
 * 于是 await 永久悬挂、事件循环空转、进程静默退出 → 测试看着是绿的，实际只跑了一半。
 */
function close(srv) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { if (srv.closeAllConnections) srv.closeAllConnections() } catch (e) { /* 无此 API */ }
      resolve()
    }, 800)
    srv.close(() => { clearTimeout(timer); resolve() })
  })
}

// 全程护栏：若流程悬挂，60s 后以失败退出（而不是靠事件循环空转静默退出）
const guard = setTimeout(() => {
  console.error('契约测试在 60s 内未跑完（存在悬挂），按失败处理')
  process.exit(1)
}, 60000)

;(async () => {
  console.log('== 契约：端口判定（与 Python is_port_free 同语义）==')

  const busyPort = await freePort()
  const busy = await listenNet(busyPort)
  const vBusy = await B.isPortFree(busyPort, CONTRACT.host)
  check('端口被监听 → isPortFree 为假', () => {
    assert.strictEqual(vBusy, CONTRACT.port.listening_is_free, '实际 ' + vBusy)
  })
  await close(busy)

  const idlePort = await freePort()
  const vIdle = await B.isPortFree(idlePort, CONTRACT.host)
  check('端口空闲 → isPortFree 为真', () => {
    assert.strictEqual(vIdle, CONTRACT.port.closed_is_free, '实际 ' + vIdle)
  })

  console.log('\n== 契约：健康判定（与 Python health_ok 同语义）==')

  const p200 = await freePort()
  const s200 = await listenHttp(p200, 200)
  check('就绪检查路径来自契约', () => {
    assert.strictEqual(B.HEALTH_PATH, CONTRACT.healthPath)
  })
  const h200 = await B.healthOk('http://' + CONTRACT.host + ':' + p200 + '/')
  check('HTTP 200 → 就绪', () => {
    assert.strictEqual(h200, CONTRACT.health.status_200, '实际 ' + h200)
  })
  await close(s200)

  const p404 = await freePort()
  const s404 = await listenHttp(p404, 404)
  const h404 = await B.healthOk('http://' + CONTRACT.host + ':' + p404 + '/')
  check('HTTP 404 → 不就绪（不是"有响应就算就绪"）', () => {
    assert.strictEqual(h404, CONTRACT.health.status_404, '实际 ' + h404)
  })
  await close(s404)

  const p500 = await freePort()
  const s500 = await listenHttp(p500, 500)
  const h500 = await B.healthOk('http://' + CONTRACT.host + ':' + p500 + '/')
  check('HTTP 500 → 不就绪', () => {
    assert.strictEqual(h500, CONTRACT.health.status_500, '实际 ' + h500)
  })
  await close(s500)

  const pDead = await freePort()
  const hDead = await B.healthOk('http://' + CONTRACT.host + ':' + pDead + '/', 800)
  check('端口无人监听 → 不就绪', () => {
    assert.strictEqual(hDead, CONTRACT.health.no_server, '实际 ' + hDead)
  })

  const pSilent = await freePort()
  const sSilent = await listenSilent(pSilent)
  const hSilent = await B.healthOk('http://' + CONTRACT.host + ':' + pSilent + '/', 400)
  check('TCP 可连但 HTTP 无响应 → 不就绪（超时不得当作成功）', () => {
    assert.strictEqual(hSilent, CONTRACT.health.no_response, '实际 ' + hSilent)
  })
  await close(sSilent)

  console.log('\n== 契约：环境变量注入（与 Python build_env 同键）==')

  check('注入全部约定键且无多余键', () => {
    const env = B.buildEnv({}, 8731, 'D:/data', 4242)
    const got = Object.keys(env).sort()
    const want = CONTRACT.envKeys.slice().sort()
    assert.deepStrictEqual(got, want, '实际键：' + got.join(','))
  })

  check('固定值符合契约', () => {
    const env = B.buildEnv({}, 8731, 'D:/data', 4242)
    assert.strictEqual(env.HOST, CONTRACT.fixedEnv.HOST)
    assert.strictEqual(env.PYTHONIOENCODING, CONTRACT.fixedEnv.PYTHONIOENCODING)
    assert.strictEqual(env.PYTHONUNBUFFERED, CONTRACT.fixedEnv.PYTHONUNBUFFERED)
  })

  check('动态值按入参写入（端口/数据目录/父进程）', () => {
    const env = B.buildEnv({}, 8751, 'D:/x', 987)
    assert.strictEqual(env.PORT, '8751')
    assert.strictEqual(env.GRADER_DATA_DIR, 'D:/x')
    assert.strictEqual(env.GRADER_PARENT_PID, '987', '父进程 pid 必须是字符串')
  })

  check('继承外部环境变量（PATH 等不能丢）', () => {
    const env = B.buildEnv({ PATH: '/usr/bin', CUSTOM: 'v' }, 8731, 'D:/d', 1)
    assert.strictEqual(env.PATH, '/usr/bin')
    assert.strictEqual(env.CUSTOM, 'v')
  })

  console.log('\n== 契约：命令行拼装 ==')

  check('命令行为 [解释器, server/app.py]', () => {
    const cmd = B.buildServerCmd('C:/py/python.exe', 'C:/app/server/app.py')
    assert.deepStrictEqual(cmd, ['C:/py/python.exe', 'C:/app/server/app.py'])
  })

  clearTimeout(guard)
  console.log('\n== 契约：数据目录规则（与 Python resolve_data_dir 同规则）==')

  check('环境变量 GRADER_DATA_DIR 优先', () => {
    const saved = process.env.GRADER_DATA_DIR
    process.env.GRADER_DATA_DIR = path.join(ROOT, 'tmp-datadir-probe')
    try {
      const got = B.resolveDataDir()
      assert.strictEqual(path.resolve(got), path.resolve(path.join(ROOT, 'tmp-datadir-probe')))
    } finally {
      if (saved === undefined) delete process.env.GRADER_DATA_DIR
      else process.env.GRADER_DATA_DIR = saved
    }
  })

  check('无环境变量 → 落在平台用户目录（绝不在安装目录内）', () => {
    const saved = process.env.GRADER_DATA_DIR
    delete process.env.GRADER_DATA_DIR
    try {
      const got = B.resolveDataDir()
      assert.ok(/物理作业批改|physics-grader/.test(got), '目录名不含产品名：' + got)
      assert.ok(got.indexOf(ROOT) !== 0, '数据目录落在仓库内（升级会丢数据）：' + got)
      assert.ok(got.indexOf('node_modules') === -1, '数据目录落在依赖目录内：' + got)
    } finally {
      if (saved !== undefined) process.env.GRADER_DATA_DIR = saved
    }
  })

  console.log('\n' + (failed === 0 ? '通过 ' + passed + ' / ' + passed + '，全部通过' : '失败 ' + failed + ' / ' + (passed + failed)))
  if (failed) {
    console.log('失败项：')
    failures.forEach((f) => console.log('  - ' + f))
    process.exit(1)
  }
})().catch((e) => {
  clearTimeout(guard)
  console.error('契约测试异常：', e)
  process.exit(1)
})
