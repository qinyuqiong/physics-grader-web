#!/usr/bin/env node
/**
 * scripts/verify_accuracy.js — 判分准确度真实验证（P0 遗留 #1）
 *
 * 目的：用【产品真实的判分代码路径】（grader/grading.js 装配 + grader/prompt.js 口径 +
 *       grader/validate.js 校验 + grader/worker.js 并发池）跑真实模型，再与历史任务的
 *       results.json（人工/半自动判分真值）逐题比对，回答「模型判分到底准不准」。
 *
 * 与 e2e 的区别：e2e 用 mock 测管线；本工具用真实 Key 测模型能力，输出可量化的逐题一致率。
 *
 * 用法：
 *   # 1) 干跑（不需要 Key，用 tests/e2e/mock_llm.js 验证工具链本身）
 *   node scripts/verify_accuracy.js --dry-run
 *
 *   # 2) 真实跑（Key 三种来源任选：--api-key / OPENAI_API_KEY / 应用设置页保存的 settings.json）
 *   OPENAI_API_KEY=sk-... node scripts/verify_accuracy.js \
 *     --task "../grading_data/9年级2班_第2次作业_20261008_153542" --limit 10 --model gpt-4o
 *
 * 参数：
 *   --task      历史任务目录（含 manifest.json + results.json + 图片），必填（dry-run 除外）
 *   --limit     只跑前 N 名学生（默认全部；先 --limit 2 试水控成本）
 *   --concurrency 判分并发（默认 2，避免触发限流）
 *   --model     模型 ID（默认 env OPENAI_MODEL 或 gpt-4o）
 *   --base      OpenAI 兼容端点（默认 env OPENAI_BASE 或 https://api.openai.com/v1）
 *   --api-key   Key（默认 env OPENAI_API_KEY → 回退应用 settings.json）
 *   --max-retries 单生失败重试次数（默认 1，控成本）
 *   --out-dir   报告目录（默认 data/verify，已在 .gitignore 内，含学生姓名不外传）
 *
 * 退出码：0 成功；2 缺少 Key / 参数错误；1 运行异常
 */
'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const grading = require(path.join(ROOT, 'grader', 'grading.js'))
const worker = require(path.join(ROOT, 'grader', 'worker.js'))
const prompt = require(path.join(ROOT, 'grader', 'prompt.js'))
const validate = require(path.join(ROOT, 'grader', 'validate.js'))

/* ---------------- 参数 ---------------- */
function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next == null || next.startsWith('--')) out[key] = true
    else { out[key] = next; i++ }
  }
  return out
}
const args = parseArgs(process.argv.slice(2))
const DRY = !!args['dry-run']
const TASK_DIR = args.task ? path.resolve(ROOT, String(args.task)) : null
const LIMIT = args.limit ? parseInt(args.limit, 10) : 0
const CONCURRENCY = Math.max(1, parseInt(args.concurrency || '2', 10))
const MAX_RETRIES = Math.max(0, parseInt(args['max-retries'] != null ? args['max-retries'] : '1', 10))
const OUT_DIR = path.resolve(ROOT, String(args['out-dir'] || path.join('data', 'verify')))
let BASE = String(args.base || process.env.OPENAI_BASE || 'https://api.openai.com/v1').replace(/\/+$/, '')
let MODEL = String(args.model || process.env.OPENAI_MODEL || 'gpt-4o')
const MAX_TOKENS = Math.max(256, parseInt(args['max-tokens'] || '32768', 10))
// auto=保留模型推理（默认）；off=关闭推理（thinking:{type:'disabled'}，实测同端点支持）
const THINKING = args.thinking === 'off' ? 'off' : 'auto'

/* ---------------- Key 解析：参数 → 环境变量 → 应用 settings.json ---------------- */
function readSettings() {
  const candidates = [
    process.env.APPDATA && path.join(process.env.APPDATA, '物理作业批改', 'settings.json'),
    path.join(ROOT, 'data', 'settings.json'),
  ].filter(Boolean)
  for (const p of candidates) {
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'))
      const llm = j.llm || {}
      const k = llm.apiKey || j.apiKey
      if (k) return { key: k, base: llm.base, model: llm.model, from: p }
    } catch (e) { /* 无该文件 */ }
  }
  return null
}
let API_KEY = args['api-key'] ? String(args['api-key']) : (process.env.OPENAI_API_KEY || '')
let KEY_SOURCE = API_KEY ? (args['api-key'] ? '参数' : '环境变量') : ''
if (!DRY) {
  const s = readSettings()
  if (!API_KEY && s) { API_KEY = s.key; KEY_SOURCE = s.from }
  // 端点与模型同样沿用设置页配置，避免默认落到 gpt-4o/openai.com 造成误报
  if (s) {
    if (!args.base && !process.env.OPENAI_BASE && s.base) BASE = String(s.base).replace(/\/+$/, '')
    if (!args.model && !process.env.OPENAI_MODEL && s.model) MODEL = String(s.model)
  }
}
if (DRY) { BASE = 'http://127.0.0.1:8812/v1'; API_KEY = 'mock'; KEY_SOURCE = 'mock（干跑）' }

/* ---------------- 工具 ---------------- */
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }
function fileToDataUrl(file) {
  const buf = fs.readFileSync(file)
  const mime = MIME[path.extname(file).toLowerCase()] || 'image/jpeg'
  return 'data:' + mime + ';base64,' + buf.toString('base64')
}
const round4 = (x) => Math.round(x * 10000) / 10000
const pct = (x) => (x * 100).toFixed(1) + '%'
function normalizeName(s) {
  return String(s == null ? '' : s).replace(/[?？\s]/g, '').trim()
}

/* ---------------- 真实 LLM 调用（OpenAI 兼容 SSE） ---------------- */
async function callChat({ model, messages, signal }) {
  const res = await fetch(BASE + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + API_KEY },
    body: JSON.stringify(Object.assign(
      { model, messages, stream: true, temperature: 0, max_tokens: MAX_TOKENS },
      THINKING === 'off' ? { thinking: { type: 'disabled' } } : {},
    )),
    signal,
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    const err = new Error('LLM 返回 ' + res.status + ': ' + body.slice(0, 300))
    if (res.status === 429) err.retryAfterMs = 5000
    throw err
  }
  const decoder = new TextDecoder()
  let buf = ''
  let text = ''
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true })
    let nl
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') continue
      try {
        const j = JSON.parse(payload)
        const d = j.choices && j.choices[0] && j.choices[0].delta
        if (d && d.content) text += d.content
      } catch (e) { /* 半行容错 */ }
    }
  }
  return text
}

/* ---------------- 数据集装配 ---------------- */
function loadDataset(taskDir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(taskDir, 'manifest.json'), 'utf8'))
  const results = JSON.parse(fs.readFileSync(path.join(taskDir, 'results.json'), 'utf8'))
  const gtByKey = new Map()
  for (const s of results.students || []) {
    const key = (s.imagePaths || []).map((p) => path.basename(p)).sort().join('|')
    gtByKey.set(key, s)
  }
  const rows = []
  for (const s of manifest.students || []) {
    const key = (s.homework || []).map((p) => path.basename(p)).sort().join('|')
    rows.push({ manifest: s, gt: gtByKey.get(key) || null, key })
  }
  const matched = rows.filter((r) => r.gt).length
  if (!manifest.standardAnswers || !manifest.standardAnswers.length) throw new Error('manifest 缺少标准答案图')
  if (matched === 0) throw new Error('真值关联失败：manifest 与 results.json 的 imagePaths 无交集')
  const first = (results.students || [])[0] || {}
  const expectedQuestions = Array.from(new Set((first.questions || []).map((q) => q.q))).sort((a, b) => a - b)
  const expectedTotal = first.totalScore
  return { manifest, results, rows, matched, expectedQuestions, expectedTotal }
}

/* ---------------- 单生比对 ---------------- */
function compareStudent(pred, gt) {
  const qMap = new Map((pred.questions || []).map((q) => [q.q, q]))
  const mismatches = []
  let qTotal = 0
  let qMatch = 0
  let falseNegative = 0 // 真值对、判成错（严重点：打击学生）
  let falsePositive = 0 // 真值错、判成对（放水）
  for (const gq of gt.questions || []) {
    const pq = qMap.get(gq.q)
    if (!pq) continue
    qTotal++
    const ok = !!pq.correct === !!gq.correct
    if (ok) qMatch++
    else {
      if (gq.correct && !pq.correct) falseNegative++
      if (!gq.correct && pq.correct) falsePositive++
      mismatches.push({
        q: gq.q,
        gtCorrect: !!gq.correct,
        predCorrect: !!pq.correct,
        gtAnswer: gq.studentAnswer,
        predAnswer: pq.studentAnswer,
        comment: pq.comment,
      })
    }
  }
  return {
    gtName: gt.name,
    predName: pred.name,
    nameMatch: normalizeName(pred.name) === normalizeName(gt.name) && !!normalizeName(gt.name),
    score: pred.score,
    gtScore: gt.score,
    scoreDiff: Number.isFinite(pred.score) && Number.isFinite(gt.score) ? Math.round((pred.score - gt.score) * 100) / 100 : null,
    qTotal,
    qMatch,
    mismatches,
    falseNegative,
    falsePositive,
  }
}

/* ---------------- 报告 ---------------- */
function writeReports(report) {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const base = path.join(OUT_DIR, 'accuracy-' + (report.taskId || 'task') + '-' + stamp)
  fs.writeFileSync(base + '.json', JSON.stringify(report, null, 2), 'utf8')

  const s = report.summary
  const lines = []
  lines.push('# 判分准确度验证报告' + (report.dryRun ? '（干跑，非真实模型）' : ''))
  lines.push('')
  lines.push('- 任务：`' + report.taskId + '`（学生 ' + report.studentCount + ' 人 × ' + report.questionCount + ' 题，满分 ' + report.totalScore + '）')
  lines.push('- 模型：`' + report.model + '`　Key 来源：' + report.keySource)
  lines.push('- 时间：' + report.startedAt + '　耗时：' + report.elapsedSec + 's')
  lines.push('')
  lines.push('## 汇总')
  lines.push('')
  lines.push('| 指标 | 值 |')
  lines.push('|---|---|')
  lines.push('| 逐题一致率 | **' + pct(s.qAgreement) + '**（' + s.qMatch + '/' + s.qTotal + '） |')
  lines.push('| 全对人数 | ' + s.studentExact + ' / ' + s.studentDone + ' |')
  lines.push('| 总分平均绝对差 | ' + s.maeScore + ' 分 |')
  lines.push('| 总分最大差 | ' + s.maxScoreDiff + ' 分 |')
  lines.push('| 把对判错（false negative） | ' + s.falseNegative + ' 题 |')
  lines.push('| 把错判对（false positive） | ' + s.falsePositive + ' 题 |')
  lines.push('| 姓名识别一致 | ' + s.nameMatch + ' / ' + s.studentDone + ' |')
  lines.push('')
  lines.push('## 逐生明细')
  lines.push('')
  lines.push('| # | 真值姓名 | 识别姓名 | 题对/总 | 得分 vs 真值 | 不一致题号 |')
  lines.push('|---|---|---|---|---|---|')
  for (const st of report.students) {
    if (st.error) {
      lines.push('| ' + st.idx + ' | ' + st.gtName + ' | — | — | — | 失败：' + String(st.error).slice(0, 40) + ' |')
      continue
    }
    lines.push('| ' + st.idx + ' | ' + st.gtName + ' | ' + (st.predName || '—') + ' | ' +
      st.qMatch + '/' + st.qTotal + ' | ' + st.score + ' vs ' + st.gtScore + ' | ' +
      (st.mismatches.map((m) => m.q).join(',') || '—') + ' |')
  }
  fs.writeFileSync(base + '.md', lines.join('\n') + '\n', 'utf8')
  return base
}

/* ---------------- 主流程 ---------------- */
async function main() {
  let mockProc = null
  let dataset
  if (DRY) {
    dataset = loadDataset(path.resolve(ROOT, '..', 'grading_data', '9年级2班_第2次作业_20261008_153542'))
    mockProc = spawn(process.execPath, [path.join(ROOT, 'tests', 'e2e', 'mock_llm.js')], {
      env: Object.assign({}, process.env, { MOCK_PORT: '8812' }),
      stdio: 'ignore',
    })
    await new Promise((r) => setTimeout(r, 800))
    console.log('[dry-run] mock LLM 已启动 127.0.0.1:8812')
  } else {
    if (!TASK_DIR) { console.error('缺少 --task（历史任务目录）'); process.exit(2) }
    if (!API_KEY) {
      console.error('缺少 API Key。三种方式任选：\n' +
        '  1) --api-key sk-...\n' +
        '  2) OPENAI_API_KEY=sk-... node scripts/verify_accuracy.js ...\n' +
        '  3) 在应用「设置」页保存 Key（写入 settings.json）后重跑本命令')
      process.exit(2)
    }
    dataset = loadDataset(TASK_DIR)
  }

  const { manifest, rows, matched, expectedQuestions, expectedTotal } = dataset
  let todo = rows.filter((r) => r.gt)
  if (LIMIT > 0) todo = todo.slice(0, LIMIT)
  const taskId = (dataset.manifest && dataset.manifest.taskId) ||
    path.basename(TASK_DIR || path.dirname(path.dirname(manifest.standardAnswers[0].path)))

  console.log('任务：' + taskId)
  console.log('学生：' + rows.length + ' 人（真值关联 ' + matched + ' 人），本次跑 ' + todo.length + ' 人；并发 ' + CONCURRENCY + '；模型 ' + MODEL + '；预算 ' + MAX_TOKENS + '；推理 ' + THINKING)

  const ctxTask = {
    standardAnswerImages: manifest.standardAnswers.map((s) => ({ index: s.index, path: s.path })),
  }
  const adapters = {
    storage: { imageUrl: async (p) => p },
    llm: {
      listModels: async () => [{ id: MODEL, name: MODEL, disabled: false }],
      chatStream: async (opts, onDelta) => {
        const ac = new AbortController()
        const timer = setTimeout(() => ac.abort(), 240000)
        try {
          const text = await callChat({ model: opts.model, messages: opts.messages, signal: ac.signal })
          if (onDelta) onDelta(text)
          return text
        } finally { clearTimeout(timer) }
      },
    },
  }

  const collected = new Map() // idx -> {result} | {error}
  const started = Date.now()
  const deps = grading.createGradingDeps({
    adapters,
    task: ctxTask,
    expectedQuestions: DRY ? undefined : expectedQuestions,
    expectedTotal: DRY ? undefined : expectedTotal,
    model: MODEL,
    concurrency: CONCURRENCY,
    maxRetries: MAX_RETRIES,
    baseDelayMs: 800,
    fetchImageAsDataUrl: async (file) => fileToDataUrl(file),
    onStudentDone: (student, result) => { collected.set(student.idx, { result }); },
  })

  const task = {
    taskId,
    students: todo.map((r) => ({
      idx: r.manifest.index,
      name: '',
      name_image_path: r.manifest.nameImage,
      homework_image_paths: r.manifest.homework,
      gradingStatus: 'pending',
    })),
  }

  const out = await worker.gradeTask(task, deps)
  for (const r of out.results) {
    if (!r.ok) collected.set(r.item.idx, { error: (r.error && r.error.message) || String(r.error) })
  }

  /* ---- 汇总 ---- */
  const detail = []
  let qTotal = 0, qMatch = 0, studentExact = 0, studentDone = 0
  let diffSum = 0, diffCount = 0, maxDiff = 0, nameMatch = 0, fn = 0, fp = 0
  for (const r of todo) {
    const got = collected.get(r.manifest.index)
    if (!got || !got.result) {
      detail.push({ idx: r.manifest.index, gtName: r.gt.name, error: (got && got.error) || '未返回结果' })
      continue
    }
    const cmp = compareStudent(got.result, r.gt)
    detail.push(Object.assign({ idx: r.manifest.index }, cmp))
    studentDone++
    qTotal += cmp.qTotal
    qMatch += cmp.qMatch
    if (cmp.mismatches.length === 0) studentExact++
    if (cmp.scoreDiff != null) { diffSum += Math.abs(cmp.scoreDiff); diffCount++; maxDiff = Math.max(maxDiff, Math.abs(cmp.scoreDiff)) }
    if (cmp.nameMatch) nameMatch++
    fn += cmp.falseNegative
    fp += cmp.falsePositive
  }
  const report = {
    taskId,
    dryRun: DRY,
    model: MODEL,
    maxTokens: MAX_TOKENS,
    thinking: THINKING,
    keySource: KEY_SOURCE,
    startedAt: new Date(started).toISOString(),
    elapsedSec: Math.round((Date.now() - started) / 100) / 10,
    studentCount: rows.length,
    questionCount: expectedQuestions.length,
    totalScore: expectedTotal,
    summary: {
      studentDone,
      qTotal,
      qMatch,
      qAgreement: qTotal ? round4(qMatch / qTotal) : 0,
      studentExact,
      maeScore: diffCount ? Math.round((diffSum / diffCount) * 100) / 100 : null,
      maxScoreDiff: maxDiff,
      nameMatch,
      falseNegative: fn,
      falsePositive: fp,
    },
    students: detail,
  }
  const base = writeReports(report)

  console.log('\n===== 汇总 =====')
  console.log('逐题一致率: ' + pct(report.summary.qAgreement) + '（' + qMatch + '/' + qTotal + '）')
  console.log('全对人数: ' + studentExact + '/' + studentDone + '；姓名识别一致: ' + nameMatch + '/' + studentDone)
  console.log('总分平均绝对差: ' + report.summary.maeScore + ' 分；最大差: ' + maxDiff + ' 分')
  console.log('把对判错: ' + fn + ' 题；把错判对: ' + fp + ' 题')
  console.log('报告: ' + base + '.json / .md')
  if (DRY) console.log('（干跑模式：模型输出为 mock，指标仅用于验证工具链，不代表真实准确度）')

  if (mockProc) mockProc.kill()
  process.exit(0)
}

main().catch((e) => {
  console.error('验证失败：' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
