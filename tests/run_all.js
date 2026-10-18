/**
 * tests/run_all.js — physics-grader-web 纯逻辑单元测试（零依赖，node 直接运行）
 *
 * 覆盖：grader/format.js（班级键/文件名净化）、grader/stats.js（统计口径，回归基线=
 * grade_results.py）、grader/validate.js（判分输出校验）、grader/worker.js（并发池/重试/断点续判）。
 *
 * 运行：node tests/run_all.js   （预期：全部通过，退出码 0）
 */
'use strict'

const path = require('path')
const assert = require('assert')

const ROOT = path.join(__dirname, '..')

let passed = 0
let failed = 0
const failures = []

function test(name, fn) {
  try {
    fn()
    passed++
    console.log('  ok  ' + name)
  } catch (err) {
    failed++
    failures.push({ name, err })
    console.log('  FAIL ' + name + ' :: ' + err.message)
  }
}
function section(title) { console.log('\n== ' + title + ' ==') }

/* ================= 1. format.js ================= */
section('grader/format.js')
const format = require(path.join(ROOT, 'grader', 'format.js'))

test('classKey 剥离「_第N次作业」后缀', () => {
  assert.strictEqual(format.classKey('9年级2班_第2次作业'), '9年级2班')
  assert.strictEqual(format.classKey('9年级1班_第10次作业'), '9年级1班')
})
test('classKey 无后缀时原样返回', () => {
  assert.strictEqual(format.classKey('9年级1班'), '9年级1班')
  assert.strictEqual(format.classKey(' 9年级1班 '), '9年级1班')
})
test('sanitizeName 替换非法字符并防空', () => {
  assert.strictEqual(format.sanitizeName('9/2班'), '9_2班')
  assert.strictEqual(format.sanitizeName('a:b*c?d"e<f>g|h'), 'a_b_c_d_e_f_g_h')
  assert.strictEqual(format.sanitizeName('  .'), '未命名')
  assert.strictEqual(format.sanitizeName(''), '未命名')
  assert.strictEqual(format.sanitizeName(null), '未命名')
})
test('taskId 由班级键+次数+时间戳构成', () => {
  const id = format.taskId('9年级2班', 2, '20261018_195500')
  assert.strictEqual(id, '9年级2班_第2次作业_20261018_195500')
})
test('nowStamp 格式 YYYYMMDD_HHMMSS', () => {
  const s = format.nowStamp(new Date(2026, 9, 18, 19, 55, 0))
  assert.strictEqual(s, '20261018_195500')
})
test('fmtBytes 人类可读', () => {
  assert.strictEqual(format.fmtBytes(512), '512 B')
  assert.strictEqual(format.fmtBytes(2048), '2.0 KB')
  assert.strictEqual(format.fmtBytes(5 * 1024 * 1024), '5.0 MB')
})

/* ================= 2. stats.js（回归基线：grade_results.py） ================= */
section('grader/stats.js')
const stats = require(path.join(ROOT, 'grader', 'stats.js'))

// 夹具：3 名学生（含 1 名缺交）、4 道题；期望值按 grade_results.py 口径手算
const FIXTURE_STUDENTS = [
  {
    name: '张三', score: 3, totalScore: 4,
    questions: [
      { q: 1, correct: true, standardAnswer: 'A' },
      { q: 2, correct: true, standardAnswer: 'C' },
      { q: 3, correct: false, standardAnswer: 'B' },
      { q: 4, correct: false, standardAnswer: 'D' },
    ],
  },
  {
    name: '李四', score: 4, totalScore: 4,
    questions: [
      { q: 1, correct: true, standardAnswer: 'A' },
      { q: 2, correct: true, standardAnswer: 'C' },
      { q: 3, correct: true, standardAnswer: 'B' },
      { q: 4, correct: true, standardAnswer: 'D' },
    ],
  },
  {
    name: '王五', score: 0, totalScore: 4,
    questions: [
      { q: 1, correct: false, standardAnswer: 'A', studentAnswer: '缺交' },
      { q: 2, correct: false, standardAnswer: 'C', studentAnswer: '缺交' },
      { q: 3, correct: false, standardAnswer: 'B', studentAnswer: '缺交' },
      { q: 4, correct: false, standardAnswer: 'D', studentAnswer: '缺交' },
    ],
  },
]

test('computeClassSummary 整体正确率保留 4 位（7/12=0.5833）', () => {
  const s = stats.computeClassSummary(FIXTURE_STUDENTS)
  assert.strictEqual(s.overallAccuracy, 0.5833)
})
test('computeClassSummary 各题统计含缺交、errorRate 4 位', () => {
  const s = stats.computeClassSummary(FIXTURE_STUDENTS)
  assert.deepStrictEqual(s.perQuestionStats, [
    { q: 1, correctCount: 2, totalCount: 3, errorRate: 0.3333 },
    { q: 2, correctCount: 2, totalCount: 3, errorRate: 0.3333 },
    { q: 3, correctCount: 1, totalCount: 3, errorRate: 0.6667 },
    { q: 4, correctCount: 1, totalCount: 3, errorRate: 0.6667 },
  ])
})
test('computeClassSummary 自动归纳 commonErrors（错题+缺交名单）', () => {
  const s = stats.computeClassSummary(FIXTURE_STUDENTS)
  assert.ok(s.commonErrors.some((e) => e === '第3题：标准答案「B」，错误/缺交：张三、王五。'))
  assert.ok(s.commonErrors.some((e) => e === '第4题：标准答案「D」，错误/缺交：张三、王五。'))
})
test('computeClassSummary 尊重调用方覆盖的 commonErrors', () => {
  const s = stats.computeClassSummary(FIXTURE_STUDENTS, { commonErrors: ['自定义'] })
  assert.deepStrictEqual(s.commonErrors, ['自定义'])
})
test('computeClassSummary 空名单不除零', () => {
  const s = stats.computeClassSummary([])
  assert.strictEqual(s.overallAccuracy, 0)
  assert.deepStrictEqual(s.perQuestionStats, [])
})
test('withAbsentStudents 按名册补缺交 0 分（问句口径）', () => {
  const stdMap = { 1: 'A', 2: 'C', 3: 'B', 4: 'D' }
  const out = stats.withAbsentStudents(FIXTURE_STUDENTS.slice(0, 2), ['王五'], stdMap, 4)
  assert.strictEqual(out.length, 3)
  const absent = out[2]
  assert.strictEqual(absent.name, '王五')
  assert.strictEqual(absent.score, 0)
  assert.strictEqual(absent.totalScore, 4)
  assert.strictEqual(absent.questions.length, 4)
  assert.strictEqual(absent.questions[0].studentAnswer, '缺交')
  assert.ok(absent.questions[0].comment.includes('缺交'))
})
test('studentScoreOf 累加每题得分（含半对 0.5）', () => {
  const qs = [
    { q: 1, correct: true, score: 2 },
    { q: 2, correct: false, score: 0.5, comment: '步骤对结果错' },
    { q: 3, correct: false, score: 0 },
  ]
  assert.strictEqual(stats.studentScoreOf(qs), 2.5)
})

/* ================= 3. validate.js ================= */
section('grader/validate.js')
const validate = require(path.join(ROOT, 'grader', 'validate.js'))

const GOOD_RESULT = {
  name: '李柯', nameConfidence: 'high',
  questions: [
    { q: 1, correct: true, studentAnswer: 'A', standardAnswer: 'A', score: 2, comment: '' },
    { q: 2, correct: false, studentAnswer: 'B', standardAnswer: 'C', score: 0, comment: '概念混淆' },
  ],
  score: 2, totalScore: 4, summary: '整体情况',
}

test('validateGradingResult 合法结果通过', () => {
  const r = validate.validateGradingResult(GOOD_RESULT, { expectedQuestions: [1, 2], expectedTotal: 4 })
  assert.strictEqual(r.ok, true)
  assert.deepStrictEqual(r.errors, [])
})
test('缺题被拒绝', () => {
  const bad = { ...GOOD_RESULT, questions: [GOOD_RESULT.questions[0]] }
  const r = validate.validateGradingResult(bad, { expectedQuestions: [1, 2], expectedTotal: 4 })
  assert.strictEqual(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('缺少题目')))
})
test('score 与逐题得分和不一致被拒绝', () => {
  const bad = { ...GOOD_RESULT, score: 3 }
  const r = validate.validateGradingResult(bad, { expectedQuestions: [1, 2], expectedTotal: 4 })
  assert.strictEqual(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('score')))
})
test('totalScore 与期望不符被拒绝', () => {
  const bad = { ...GOOD_RESULT, totalScore: 5 }
  const r = validate.validateGradingResult(bad, { expectedQuestions: [1, 2], expectedTotal: 4 })
  assert.strictEqual(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('totalScore')))
})
test('姓名为空产生告警不阻断', () => {
  const bad = { ...GOOD_RESULT, name: '' }
  const r = validate.validateGradingResult(bad, { expectedQuestions: [1, 2], expectedTotal: 4 })
  assert.strictEqual(r.ok, true)
  assert.ok(r.warnings.some((w) => w.includes('姓名')))
})
test('题号重复被拒绝', () => {
  const bad = { ...GOOD_RESULT, questions: [GOOD_RESULT.questions[0], { ...GOOD_RESULT.questions[0] }] }
  const r = validate.validateGradingResult(bad, { expectedQuestions: [1, 2], expectedTotal: 4 })
  assert.strictEqual(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('重复')))
})
test('parseLlmJson 剥掉 markdown 围栏', () => {
  const txt = '```json\n{"a": 1, "b": [2, 3]}\n```'
  assert.deepStrictEqual(validate.parseLlmJson(txt), { a: 1, b: [2, 3] })
})
test('parseLlmJson 容忍前后杂音', () => {
  const txt = '好的，结果如下：\n{"name": "x"}\n以上。'
  assert.deepStrictEqual(validate.parseLlmJson(txt), { name: 'x' })
})
test('parseLlmJson 无 JSON 对象时抛错', () => {
  assert.throws(() => validate.parseLlmJson('完全没有 JSON'))
})

/* ================= 4. prompt.js ================= */
section('grader/prompt.js')
const prompt = require(path.join(ROOT, 'grader', 'prompt.js'))

test('判分系统提示词含评分规则要点', () => {
  const p = prompt.buildGradingSystemPrompt()
  assert.ok(p.includes('初中物理'))
  assert.ok(p.includes('半对'))
  assert.ok(p.includes('字迹'))
  assert.ok(p.includes('JSON'))
})
test('闸门系统提示词要求输出匹配判定 JSON', () => {
  const p = prompt.buildGateSystemPrompt()
  assert.ok(p.includes('match'))
  assert.ok(p.includes('题型'))
})
test('图片消息三候选构造器', () => {
  const parts = prompt.imageParts([
    { kind: 'dataurl', url: 'data:image/jpeg;base64,AAA' },
    { kind: 'bare64', url: 'BBB' },
  ])
  assert.strictEqual(parts.length, 2)
  assert.deepStrictEqual(parts[0], { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAA' } })
  assert.deepStrictEqual(parts[1], { type: 'image_url', image_url: { url: 'BBB' } })
})

/* ================= 5. worker.js ================= */
section('grader/worker.js')
const worker = require(path.join(ROOT, 'grader', 'worker.js'))

async function runAsyncTests() {
  const tests = []
  const atest = (name, fn) => tests.push({ name, fn })

  atest('并发池限制并发上限且全部完成', async () => {
    const pool = worker.createPool(2)
    let running = 0, maxRunning = 0
    const items = [1, 2, 3, 4, 5]
    const res = await pool.run(items, async (n) => {
      running++; maxRunning = Math.max(maxRunning, running)
      await new Promise((r) => setTimeout(r, 10))
      running--
      return n * 2
    })
    assert.strictEqual(res.done, 5)
    assert.strictEqual(res.failed, 0)
    assert.ok(maxRunning <= 2, '并发超限: ' + maxRunning)
    assert.deepStrictEqual(res.results.map((r) => r.value).sort((a, b) => a - b), [2, 4, 6, 8, 10])
  })

  atest('单任务失败不阻塞其他任务', async () => {
    const pool = worker.createPool(3)
    const res = await pool.run([1, 2, 3], async (n) => {
      if (n === 2) throw new Error('boom')
      return n
    }, { maxRetries: 1, sleep: () => Promise.resolve() })
    assert.strictEqual(res.done, 2)
    assert.strictEqual(res.failed, 1)
    const failed = res.results.find((r) => !r.ok)
    assert.strictEqual(failed.item, 2)
    assert.ok(failed.error.message.includes('boom'))
  })

  atest('重试：失败两次后第三次成功', async () => {
    const pool = worker.createPool(1)
    let attempts = 0
    const slept = []
    const res = await pool.run(['x'], async () => {
      attempts++
      if (attempts < 3) { const e = new Error('gateway_model_unavailable'); throw e }
      return 'ok'
    }, { maxRetries: 3, baseDelayMs: 100, sleep: (ms) => { slept.push(ms); return Promise.resolve() } })
    assert.strictEqual(attempts, 3)
    assert.strictEqual(res.done, 1)
    assert.deepStrictEqual(slept, [100, 200]) // 指数退避
  })

  atest('quota_rate_limited 按 retryAfterMs 退避', async () => {
    const pool = worker.createPool(1)
    let attempts = 0
    const slept = []
    const res = await pool.run(['x'], async () => {
      attempts++
      if (attempts === 1) { const e = new Error('quota_rate_limited'); e.retryAfterMs = 1500; throw e }
      return 'ok'
    }, { maxRetries: 2, baseDelayMs: 100, sleep: (ms) => { slept.push(ms); return Promise.resolve() } })
    assert.strictEqual(res.done, 1)
    assert.deepStrictEqual(slept, [1500])
  })

  atest('gradeTask 跳过已 graded 学生（断点续判）', async () => {
    const task = {
      taskId: 't1',
      students: [
        { idx: 1, name: '甲', gradingStatus: 'graded' },
        { idx: 2, name: '乙', gradingStatus: 'pending' },
        { idx: 3, name: '丙', gradingStatus: 'pending' },
      ],
    }
    const graded = []
    const out = await worker.gradeTask(task, {
      gradeStudent: async (s) => ({ name: s.name, score: 4, totalScore: 4, questions: [] }),
      validate: () => ({ ok: true, errors: [], warnings: [] }),
      sleep: () => Promise.resolve(),
      onStudentDone: (s, r) => graded.push(s.idx),
    })
    assert.strictEqual(out.total, 3)
    assert.strictEqual(out.skipped, 1)
    assert.strictEqual(out.done, 2)
    assert.strictEqual(out.failed, 0)
    assert.deepStrictEqual(graded, [2, 3])
  })

  atest('gradeTask 校验失败重判后仍败标记 failed 且不阻塞', async () => {
    const task = {
      taskId: 't2',
      students: [
        { idx: 1, name: '甲', gradingStatus: 'pending' },
        { idx: 2, name: '乙', gradingStatus: 'pending' },
      ],
    }
    let calls = 0
    const done = []
    const out = await worker.gradeTask(task, {
      gradeStudent: async (s) => {
        calls++
        if (s.idx === 1) return { name: '甲', score: 99, totalScore: 4, questions: [] } // 永远校验不过
        return { name: '乙', score: 4, totalScore: 4, questions: [] }
      },
      validate: (r) => (r.score === 99 ? { ok: false, errors: ['score 不一致'], warnings: [] } : { ok: true, errors: [], warnings: [] }),
      sleep: () => Promise.resolve(),
      maxRetries: 2,
      onStudentDone: (s) => done.push(s.idx),
    })
    assert.strictEqual(out.failed, 1)
    assert.strictEqual(out.done, 1)
    assert.deepStrictEqual(done, [2])
    assert.ok(calls >= 3, '失败学生应重判: ' + calls)
    const failedStudent = out.results.find((r) => !r.ok)
    assert.strictEqual(failedStudent.item.idx, 1)
  })

  atest('gradeTask 进度回调按完成数推进', async () => {
    const task = { taskId: 't3', students: [1, 2, 3].map((i) => ({ idx: i, name: 'S' + i, gradingStatus: 'pending' })) }
    const progress = []
    await worker.gradeTask(task, {
      gradeStudent: async (s) => ({ name: s.name, score: 1, totalScore: 1, questions: [] }),
      validate: () => ({ ok: true, errors: [], warnings: [] }),
      sleep: () => Promise.resolve(),
      onProgress: (p) => progress.push(p),
      concurrency: 2,
    })
    assert.strictEqual(progress.length, 3)
    assert.deepStrictEqual(progress.map((p) => p.done), [1, 2, 3])
  })

  for (const t of tests) {
    try {
      await t.fn()
      passed++
      console.log('  ok  ' + t.name)
    } catch (err) {
      failed++
      failures.push({ name: t.name, err })
      console.log('  FAIL ' + t.name + ' :: ' + err.message)
    }
  }
}

runAsyncTests().then(() => {
  console.log('\n========================================')
  console.log('通过 ' + passed + ' / ' + (passed + failed) + (failed ? '，失败 ' + failed : '，全部通过'))
  if (failed) {
    for (const f of failures) console.log(' - ' + f.name + ': ' + f.err.message)
    process.exit(1)
  }
  process.exit(0)
})
