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
test('parseLlmJson 容忍 JSON 后带右括号的说明文字', () => {
  // 实测失败样本：JSON 之后又出现 '}'，旧实现 first-{-to-last-} 切片会带进尾巴
  const txt = '{"a":1}\n说明：若学生写了 } 则按未作答处理'
  assert.deepStrictEqual(validate.parseLlmJson(txt), { a: 1 })
})
test('parseLlmJson 容忍字符串内的花括号与转义引号', () => {
  const txt = '{"comment":"答案是 {x} 集合，写 \\"对\\" 即可","score":1}'
  assert.strictEqual(validate.parseLlmJson(txt).score, 1)
})
test('normalizeResult 用逐题得分和纠正模型自加总分', () => {
  const bad = { ...GOOD_RESULT, score: 3 }
  const r = validate.normalizeResult(bad, { expectedTotal: 4 })
  assert.strictEqual(r.score, 2)
  assert.strictEqual(r.modelScore, 3)
  assert.strictEqual(validate.validateGradingResult(r, { expectedQuestions: [1, 2], expectedTotal: 4 }).ok, true)
})
test('normalizeResult 缺 score 时按逐题和补齐', () => {
  const bad = { ...GOOD_RESULT }
  delete bad.score
  assert.strictEqual(validate.normalizeResult(bad, {}).score, 2)
})
test('normalizeResult 满分以任务期望为准', () => {
  const bad = { ...GOOD_RESULT, totalScore: 5 }
  const r = validate.normalizeResult(bad, { expectedTotal: 4 })
  assert.strictEqual(r.totalScore, 4)
  assert.strictEqual(r.modelTotalScore, 5)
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

  const clipMod = require(path.join(ROOT, 'ui', 'clipboard.js'))

  function fakeDoc(execOk) {
    return {
      body: { appendChild: function () {}, removeChild: function () {} },
      createElement: function () { return { style: {}, setAttribute: function () {}, select: function () {} } },
      execCommand: function () { return execOk },
    }
  }

  atest('clipboard：async API 成功时不触发降级', async () => {
    let legacyUsed = false
    const env = {
      navigator: { clipboard: { writeText: () => Promise.resolve() } },
      document: {
        body: {}, execCommand: () => true,
        createElement: () => { legacyUsed = true; return {} },
      },
    }
    await clipMod.copyText('abc', env)
    assert.strictEqual(legacyUsed, false, '不应走降级路径')
  })

  atest('clipboard：被拒时无条件降级到 execCommand（原实现的缺陷）', async () => {
    const env = {
      navigator: { clipboard: { writeText: () => Promise.reject(new Error('Write permission denied')) } },
      document: fakeDoc(true),
    }
    await clipMod.copyText('http://192.168.1.3:8731/', env)
  })

  atest('clipboard：两者都失败才报错，且错误可读', async () => {
    const env = {
      navigator: { clipboard: { writeText: () => Promise.reject(new Error('denied')) } },
      document: fakeDoc(false),
    }
    await assert.rejects(() => clipMod.copyText('abc', env), /不允许剪贴板写入/)
  })

  atest('clipboard：没有 async API 时直接走 execCommand', async () => {
    await clipMod.copyText('abc', { navigator: {}, document: fakeDoc(true) })
  })

  atest('clipboard：没有 document 时给出可读错误而非崩溃', async () => {
    await assert.rejects(() => clipMod.copyText('abc', { navigator: {} }), /不支持剪贴板写入/)
  })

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
    // 每生完成即落库（并发池内），顺序不保证，按集合比较
    assert.deepStrictEqual(graded.slice().sort(), [2, 3])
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

/* ================= 6. grading.js（P1-1 判分引擎） ================= */
section('grader/grading.js')
const grading = require(path.join(ROOT, 'grader', 'grading.js'))

// 夹具：任务含 2 张答案图（乱序传入，验证按 index 排序）；3 名学生覆盖 有姓名图/无姓名图
const GRADE_TASK = {
  taskId: 't-grade',
  standardAnswerImages: [{ index: 2, path: 'std/b.jpg' }, { index: 1, path: 'std/a.jpg' }],
}
const GRADE_STUS = [
  { idx: 1, name: '张三', name_source: 'text', homework_image_paths: ['hw/1a.jpg', 'hw/1b.jpg'] },
  { idx: 2, name: null, name_source: 'image', name_image_path: 'name/2.jpg', homework_image_paths: ['hw/2a.jpg'] },
  { idx: 3, name: '王五', name_source: 'text', homework_image_paths: ['hw/3a.jpg'] },
]

test('collectImagePaths 按 答案图(index)→姓名图→作业图 排序', () => {
  assert.deepStrictEqual(grading.collectImagePaths(GRADE_TASK, GRADE_STUS[1]),
    ['std/a.jpg', 'std/b.jpg', 'name/2.jpg', 'hw/2a.jpg'])
})
test('collectImagePaths 无姓名图时跳过姓名图', () => {
  assert.deepStrictEqual(grading.collectImagePaths(GRADE_TASK, GRADE_STUS[0]),
    ['std/a.jpg', 'std/b.jpg', 'hw/1a.jpg', 'hw/1b.jpg'])
})
test('collectImagePaths 任务无答案图时仅学生图', () => {
  assert.deepStrictEqual(grading.collectImagePaths({ taskId: 't', standardAnswerImages: [] }, GRADE_STUS[2]),
    ['hw/3a.jpg'])
})
test('buildGradingMessages system 在前、图片顺序与传入一致', () => {
  const msgs = grading.buildGradingMessages(prompt, [
    { kind: 'dataurl', url: 'data:image/jpeg;base64,AAA' },
    { kind: 'dataurl', url: 'data:image/jpeg;base64,BBB' },
  ])
  assert.strictEqual(msgs.length, 2)
  assert.strictEqual(msgs[0].role, 'system')
  assert.ok(msgs[0].content.includes('初中物理'))
  assert.strictEqual(msgs[1].role, 'user')
  assert.strictEqual(msgs[1].content[0].type, 'text')
  const imgs = msgs[1].content.filter((c) => c.type === 'image_url').map((c) => c.image_url.url)
  assert.deepStrictEqual(imgs, ['data:image/jpeg;base64,AAA', 'data:image/jpeg;base64,BBB'])
})
test('studentPatchFromResult 字段集 snake_case 且含 graded_at', () => {
  const result = { name: '李柯', nameConfidence: 'high', questions: [], score: 56, totalScore: 70, summary: '总体' }
  const patch = grading.studentPatchFromResult(GRADE_STUS[1], result, '2026-10-18T20:00:00')
  assert.deepStrictEqual(Object.keys(patch).sort(),
    ['graded_at', 'grading_result', 'grading_status', 'name', 'name_confidence', 'score', 'summary', 'total_score'])
  assert.strictEqual(patch.grading_status, 'graded')
  assert.strictEqual(patch.score, 56)
  assert.strictEqual(patch.total_score, 70)
  assert.strictEqual(patch.graded_at, '2026-10-18T20:00:00')
  assert.deepStrictEqual(patch.grading_result, result)
})
test('studentPatchFromResult 不覆盖教师录入姓名（name_source=text）', () => {
  const result = { name: '识别错名', nameConfidence: 'high', questions: [], score: 1, totalScore: 2, summary: '' }
  const patch = grading.studentPatchFromResult(GRADE_STUS[0], result, 'x')
  assert.ok(!('name' in patch))
  assert.strictEqual(patch.name_confidence, 'high')
})
test('studentPatchFromResult 有姓名图但有录入姓名时不覆盖（教师录入始终优先）', () => {
  // 回归：name_source=image 曾成为覆盖条件，导致教师录入姓名被 LLM 识别名顶掉
  const result = { name: '识别错名', nameConfidence: 'high', questions: [], score: 1, totalScore: 2, summary: '' }
  const patch = grading.studentPatchFromResult({ idx: 1, name: '张三', name_source: 'image' }, result, 'x')
  assert.ok(!('name' in patch))
})
test('studentPatchFromResult 教师已录姓名时不标「姓名待确认」（缺陷 D1 回归）', () => {
  // 既有缺陷：教师手填姓名，模型给 low → 复核页仍出现「姓名待确认」徽标
  const result = { name: '(待识别)', nameConfidence: 'low', questions: [], score: 1, totalScore: 2, summary: '' }
  const patch = grading.studentPatchFromResult({ idx: 3, name: '张三', name_source: 'text' }, result, 'x')
  assert.ok(!('name' in patch))
  assert.strictEqual(patch.name_confidence, 'high')
})
test('studentPatchFromResult 姓名为空时采纳识别名', () => {
  const result = { name: '李柯', nameConfidence: 'low', questions: [], score: 1, totalScore: 2, summary: '' }
  const patch = grading.studentPatchFromResult(GRADE_STUS[1], result, 'x')
  assert.strictEqual(patch.name, '李柯')
  assert.strictEqual(patch.name_confidence, 'low')
})
test('studentPatchFromError 仅记 error_summary（保持 pending 可续判）', () => {
  assert.deepStrictEqual(grading.studentPatchFromError(new Error('boom')), { error_summary: 'boom' })
})
test('toWorkerStudents 把 grading_status 映射为 gradingStatus', () => {
  const ws = grading.toWorkerStudents([{ idx: 1, grading_status: 'graded' }, { idx: 2, grading_status: 'pending' }, { idx: 3 }])
  assert.deepStrictEqual(ws.map((s) => s.gradingStatus), ['graded', 'pending', 'pending'])
})

/* ================= 7. index.html 脚本图完整性 ================= */
// 回归：adapters/cloud.js 与 adapters/local.js 曾未被 index.html 加载，
// 导致 getAdapters() 必抛「LocalAdapters is not a function」（本地测试暴露的 P0 blocker）。
/* ================= 5. upload.js ================= */
section('grader/upload.js')
const upload = require(path.join(ROOT, 'grader', 'upload.js'))

test('collectUploads 按真实页号保序（丢页不导致后续页前移）', () => {
  const items = [{ id: 1 }, { id: 2 }, { id: 3 }]
  const results = [
    { ok: true, value: { path: 'p1' } },
    { ok: false, error: new Error('超时') },
    { ok: true, value: { path: 'p3' } },
  ]
  const r = upload.collectUploads(results, items, '标准答案图')
  assert.deepStrictEqual(r.ok.map((o) => o.page), [1, 3])
  assert.deepStrictEqual(r.ok.map((o) => o.path), ['p1', 'p3'])
  assert.strictEqual(r.failures.length, 1)
  assert.ok(r.failures[0].includes('第 2 页'), r.failures[0])
  assert.ok(r.failures[0].includes('超时'), r.failures[0])
})
test('collectUploads 全部成功时无失败项且按页号排序', () => {
  const items = [{ id: 2 }, { id: 1 }]
  const results = [{ ok: true, value: { path: 'b' } }, { ok: true, value: { path: 'a' } }]
  const r = upload.collectUploads(results, items, 'x')
  assert.deepStrictEqual(r.ok.map((o) => o.path), ['a', 'b'])
  assert.deepStrictEqual(r.failures, [])
})
test('collectUploads 缺 id 时回退为序号', () => {
  const r = upload.collectUploads([{ ok: true, value: { path: 'p' } }], [{}], 'x')
  assert.strictEqual(r.ok[0].page, 1)
})

// 本节省样防止再犯：每个定义 window 全局的本地 JS，都必须出现在 index.html 的 script 图中。
section('index.html 脚本图')
const fs = require('fs')
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
const htmlScripts = Array.from(html.matchAll(/<script src="([^"]+)"><\/script>/g)).map((m) => m[1])
const localJsFiles = ['adapters/cloud.js', 'adapters/local.js', 'adapters/index.js',
  'grader/format.js', 'grader/stats.js', 'grader/validate.js', 'grader/prompt.js',
  'grader/worker.js', 'grader/grading.js', 'grader/upload.js', 'grader/gating.js', 'grader/progress.js', 'grader/roster.js', 'grader/review.js', 'grader/report.js', 'grader/settings.js',
  'ui/thumb.js', 'ui/qrcode-generator.js', 'ui/qr.js', 'ui/clipboard.js',
  'views/absent.js', 'views/review.js', 'views/report.js', 'views/settings.js', 'views/lan.js',
  'config.js', 'app.js']

test('index.html 引用的本地脚本全部存在（publicConfig.js 为云模式可选真值，放行）', () => {
  const optional = ['config/publicConfig.js'] // selfhost 模式 404 无害；真值文件已 gitignore
  const missing = htmlScripts.filter((s) => s.indexOf('://') === -1 &&
    optional.indexOf(s) === -1 && !fs.existsSync(path.join(ROOT, s)))
  assert.deepStrictEqual(missing, [])
})
test('index.html 加载 adapters/cloud.js 与 adapters/local.js', () => {
  assert.ok(htmlScripts.includes('adapters/cloud.js'), '缺少 adapters/cloud.js')
  assert.ok(htmlScripts.includes('adapters/local.js'), '缺少 adapters/local.js')
})
test('index.html 加载全部 grader 模块', () => {
  for (const m of ['format', 'stats', 'validate', 'prompt', 'worker', 'grading']) {
    assert.ok(htmlScripts.includes('grader/' + m + '.js'), '缺少 grader/' + m + '.js')
  }
})
test('每个 window 全局的定义文件都被 index.html 加载', () => {
  const defs = {}
  for (const f of localJsFiles) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
    for (const m of src.matchAll(/(?:window|globalThis|root)\.([A-Z][\w$]*)\s*=/g)) {
      defs[m[1]] = f
    }
  }
  const missing = Object.keys(defs).filter((name) => !htmlScripts.includes(defs[name]))
  assert.deepStrictEqual(missing.map((n) => n + '@' + defs[n]), [])
})

/* ================= 移动端适配契约（静态护栏） ================= */
section('移动端适配')

const fsMod = require('fs')
const CSS_RAW = fsMod.readFileSync(path.join(ROOT, 'styles', 'app.css'), 'utf8')
const CSS_ONE = CSS_RAW.split('\n').join(' ')
const HTML_SRC = fsMod.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
const APP_SRC = fsMod.readFileSync(path.join(ROOT, 'app.js'), 'utf8')

function has(hay, needle, why) {
  assert.ok(hay.indexOf(needle) > -1, why + '（未找到 ' + needle + '）')
}

test('窄屏任务表改为卡片列表（隐藏表头 + data-label 显示字段名）', () => {
  has(CSS_RAW, '#view-tasks .tb thead{display:none}', '缺少隐藏表头的规则')
  has(CSS_RAW, 'content:attr(data-label)', '缺少字段名前缀')
  has(CSS_RAW, '#view-tasks .tb td', '缺少卡片单元格规则')
  has(CSS_RAW, 'td.cell-task', '缺少任务名作为卡片标题的规则')
})

test('任务行渲染带 data-label（否则卡片模式只剩裸值）', () => {
  const labels = ['任务', '班级', '次数', '学生数', '状态', '创建时间']
  for (const lab of labels) {
    has(APP_SRC, 'data-label="' + lab + '"', '缺少 data-label=' + lab)
  }
})

test('移动端输入框字号 16px（低于 16px 时 iOS 聚焦会放大整页）', () => {
  has(CSS_ONE, 'input[type=text]', '缺少输入框选择器')
  has(CSS_ONE, 'font-size:16px;min-height:44px;max-width:100%', '输入框未同时提升字号与高度')
})

test('触摸设备交互目标 44px（与宽度无关，覆盖平板）', () => {
  const i = CSS_ONE.indexOf('@media (pointer:coarse)')
  assert.ok(i > -1, '缺少触摸设备媒体查询')
  const coarse = CSS_ONE.slice(i)
  has(coarse, '.btn{min-height:44px}', '触摸下 .btn 未到 44px')
  has(coarse, '.btn-sm{min-height:44px', '触摸下 .btn-sm 未到 44px')
})

test('底栏留出 iPhone 底部安全区且 body 留白足够', () => {
  has(CSS_RAW, 'env(safe-area-inset-bottom', '缺少安全区适配')
  has(CSS_ONE, 'body{padding-bottom:calc(68px', 'body 底部留白不足 60px，会被底栏遮挡')
})

test('头部按钮整组换行（否则「退出登录」单独占一行）', () => {
  has(HTML_SRC, 'class="header-actions"', '缺少按钮组容器')
  has(CSS_ONE, '.header-actions{flex:1 1 100%', '窄屏下按钮组未整行换行')
})

test('局域网开关不因未改口令而 disabled（要可点击并指路）', () => {
  const src = fsMod.readFileSync(path.join(ROOT, 'views', 'settings.js'), 'utf8')
  const i = src.indexOf('id="setLanEnabled"')
  assert.ok(i > -1, '未找到局域网开关的渲染代码')
  const seg = src.slice(i, i + 420)
  assert.ok(seg.indexOf('disabled') === -1,
    '开关仍带 disabled：灰掉的控件让用户只看到"点不动"，不知道该去改口令')
  assert.ok(seg.indexOf('data-blocked') > -1, '缺少拦截标记 data-blocked')
  assert.ok(src.indexOf('btnGoSetPwd') > -1, '缺少「先去设置登录口令」入口')
  assert.ok(src.indexOf('goSetPassword') > -1, '缺少跳转口令卡的处理函数')
  assert.ok(/lanChk\.checked\s*=\s*false/.test(src),
    '拦截时未复位勾选，界面会停在"已勾选但没生效"的错觉')
})

test('窄屏断点覆盖 iPad 竖屏（768px）', () => {
  has(CSS_ONE, 'max-width:820px', '断点仍是 720px，768 平板会走桌面布局')
})

/* ================= 首次设置口令（无出厂口令） ================= */
section('首次设置口令')

test('登录页含「首次设置」区块，且登录框单独成块', () => {
  for (const id of ['loginSetup', 'setupPwd', 'setupPwd2', 'btnSetupPwd', 'setupErr', 'loginForm']) {
    has(HTML_SRC, 'id="' + id + '"', '缺少 #' + id)
    has(APP_SRC, "'#" + id + "'", 'app.js 未引用 #' + id)
  }
})

test('前端启动时按服务端状态决定显示设置还是登录', () => {
  has(APP_SRC, 'setupState', '缺少查询初始化状态的调用')
  has(APP_SRC, 'setupPassword', '缺少首次设置口令的调用')
  assert.ok(/needSetup/.test(APP_SRC), '缺少按 initialized 切换界面的分支')
})

test('设置页不再回显出厂口令（无默认值可复制）', () => {
  const src = fsMod.readFileSync(path.join(ROOT, 'views', 'settings.js'), 'utf8')
  assert.ok(src.indexOf('pwdDefaultValue') === -1, '仍在渲染出厂口令值')
  assert.ok(src.indexOf('btnCopyPwd') === -1, '仍保留「复制口令」按钮')
  has(src, 'initialized', '设置页未使用 initialized 状态')
})

/* ================= ui/qr.js（二维码 SVG） ================= */
section('ui/qr.js（二维码）')
const qrMod = require(path.join(ROOT, 'ui', 'qr.js'))

const URL_SAMPLE = 'http://192.168.1.3:8731/'

test('toSvg 产出以 <svg 开头的合法结构', () => {
  const svg = qrMod.toSvg(URL_SAMPLE)
  assert.ok(svg.indexOf('<svg ') === 0, '开头不是 <svg')
  assert.ok(svg.indexOf('xmlns="http://www.w3.org/2000/svg"') > -1, '缺少 xmlns')
  assert.ok(svg.trim().endsWith('</svg>'), '结尾不是 </svg>')
})

test('静区默认 4 模块（扫码必需，viewBox = 模块数 + 8）', () => {
  const count = qrMod.moduleCount(URL_SAMPLE)
  const svg = qrMod.toSvg(URL_SAMPLE)
  assert.ok(svg.indexOf('viewBox="0 0 ' + (count + 8) + ' ' + (count + 8) + '"') > -1,
    'viewBox 与静区不符：count=' + count)
})

test('固定白底黑块（深色主题下反色会扫不出来）', () => {
  const svg = qrMod.toSvg(URL_SAMPLE)
  assert.ok(svg.indexOf('fill="#ffffff"') > -1, '缺少白底')
  assert.ok(svg.indexOf('fill="#000000"') > -1, '缺少黑色模块')
})

test('相同内容两次生成完全一致（无随机性）', () => {
  assert.strictEqual(qrMod.toSvg(URL_SAMPLE), qrMod.toSvg(URL_SAMPLE))
})

test('不同地址生成不同图形', () => {
  const a = qrMod.toSvg('http://192.168.1.3:8731/')
  const b = qrMod.toSvg('http://192.168.1.4:8731/')
  assert.notStrictEqual(a, b)
})

test('内容变长时模块数不减（自动升版本）', () => {
  const short = qrMod.moduleCount('a')
  const long = qrMod.moduleCount('a'.repeat(120))
  assert.ok(long > short, '长内容应升到更高版本：' + short + ' -> ' + long)
})

test('空内容明确抛错，不产出空白二维码', () => {
  assert.throws(() => qrMod.toSvg(''), /内容为空/)
  assert.throws(() => qrMod.toSvg(null), /内容为空/)
})

test('尺寸可指定（只影响 width/height，不影响 viewBox）', () => {
  const svg = qrMod.toSvg(URL_SAMPLE, { size: 96 })
  assert.ok(svg.indexOf('width="96"') > -1)
  assert.ok(svg.indexOf('height="96"') > -1)
})

/* ================= 8. ui/thumb.js（缩略图旋转辅助） ================= */
// 回归：旋转图片时缩略图曾不跟随（按钮有度数、图不转），教师无法判断旋转状态
section('ui/thumb.js')
const thumbMod = require(path.join(ROOT, 'ui', 'thumb.js'))

test('rotScale：0/180→1；90/270/越界值→宽高比补偿', () => {
  const r = Math.max(110 / 82, 82 / 110)
  assert.strictEqual(thumbMod.rotScale(0, 110, 82), 1)
  assert.strictEqual(thumbMod.rotScale(180, 110, 82), 1)
  assert.strictEqual(thumbMod.rotScale(90, 110, 82), r)
  assert.strictEqual(thumbMod.rotScale(270, 110, 82), r)
  assert.strictEqual(thumbMod.rotScale(450, 110, 82), r)
  assert.strictEqual(thumbMod.rotScale(-90, 110, 82), r)
  assert.strictEqual(thumbMod.rotScale(undefined, 110, 82), 1)
  assert.strictEqual(thumbMod.rotScale('abc', 110, 82), 1)
})
test('thumbImgHtml：无旋转无 style；90° 带 rotate+scale', () => {
  const a = thumbMod.thumbImgHtml({ url: 'blob:abc', rot: 0 }, 110, 82)
  assert.ok(a.indexOf('style') === -1, a)
  assert.ok(a.indexOf('src="blob:abc"') > -1)
  const b = thumbMod.thumbImgHtml({ url: 'blob:abc', rot: 90 }, 110, 82)
  assert.ok(b.indexOf('transform:rotate(90deg) scale(1.341)') > -1, b)
  const c = thumbMod.thumbImgHtml({ url: 'blob:abc', rot: 180 }, 110, 82)
  assert.ok(c.indexOf('transform:rotate(180deg) scale(1.000)') > -1, c)
})
test('thumbImgHtml：URL 引号转义防注入', () => {
  const h = thumbMod.thumbImgHtml({ url: 'blob:x"onerror=alert(1)', rot: 0 }, 110, 82)
  assert.ok(h.indexOf('"onerror') === -1, h)
  assert.ok(h.indexOf('&quot;') > -1)
})

/* ================= 9. gating.js（M3 答案匹配闸门） ================= */
section('grader/gating.js')
const gating = require(path.join(ROOT, 'grader', 'gating.js'))

const GATE_TASK = {
  taskId: 't-gate',
  standardAnswerImages: [{ index: 2, path: 'std/b.jpg' }, { index: 1, path: 'std/a.jpg' }],
}
function makeStudents(n) {
  const out = []
  for (let i = 1; i <= n; i++) out.push({ idx: i, name: '学生' + i, homework_image_paths: ['hw/' + i + '.jpg'] })
  return out
}

test('pickSamples 前/中/后均匀抽样（29 人 → 1/15/29）', () => {
  assert.deepStrictEqual(gating.pickSamples(makeStudents(29), 3).map((x) => x.idx), [1, 15, 29])
})
test('pickSamples 人数不足去重、空名单为空', () => {
  assert.deepStrictEqual(gating.pickSamples(makeStudents(2), 3).map((x) => x.idx), [1, 2])
  assert.deepStrictEqual(gating.pickSamples(makeStudents(1), 3).map((x) => x.idx), [1])
  assert.deepStrictEqual(gating.pickSamples([], 3), [])
})
test('pickSamples sampleSize=1 取首位；超长按人数封顶', () => {
  assert.deepStrictEqual(gating.pickSamples(makeStudents(10), 1).map((x) => x.idx), [1])
  assert.strictEqual(gating.pickSamples(makeStudents(4), 9).length, 4)
})
test('collectStdPaths 按 index 升序且跳过空路径', () => {
  assert.deepStrictEqual(gating.collectStdPaths(GATE_TASK), ['std/a.jpg', 'std/b.jpg'])
  assert.deepStrictEqual(
    gating.collectStdPaths({ standardAnswerImages: [{ index: 1 }, { index: 2, path: 'x.jpg' }] }), ['x.jpg'])
  assert.deepStrictEqual(gating.collectStdPaths({}), [])
})
test('buildGateMessages system 在前，图片=答案图+单生试卷图', () => {
  const msgs = gating.buildGateMessages(prompt, [
    { kind: 'dataurl', url: 'data:a' },
    { kind: 'dataurl', url: 'data:b' },
  ])
  assert.strictEqual(msgs.length, 2)
  assert.strictEqual(msgs[0].role, 'system')
  assert.ok(msgs[0].content.includes('校验员'))
  assert.strictEqual(msgs[1].content[0].type, 'text')
  const imgs = msgs[1].content.filter((c) => c.type === 'image_url').map((c) => c.image_url.url)
  assert.deepStrictEqual(imgs, ['data:a', 'data:b'])
})
test('parseGateResult 合法结果；evidence 缺省为空数组', () => {
  const r = gating.parseGateResult('{"match":true,"reason":"一致"}', validate.parseLlmJson)
  assert.strictEqual(r.match, true)
  assert.deepStrictEqual(r.evidence, [])
  assert.strictEqual(r.reason, '一致')
  const r2 = gating.parseGateResult(
    '```json\n{"match":false,"evidence":[{"item":"x","verdict":"不符"}],"reason":"r"}\n```',
    validate.parseLlmJson)
  assert.strictEqual(r2.match, false)
  assert.strictEqual(r2.evidence.length, 1)
})
test('parseGateResult 缺 match 或非布尔 → 抛错', () => {
  assert.throws(() => gating.parseGateResult('{"reason":"x"}', validate.parseLlmJson), /match/)
  assert.throws(() => gating.parseGateResult('{"match":"yes"}', validate.parseLlmJson), /match/)
})
test('aggregateGate 全通过 match=true；任一不符含 failed 明细与合并 reason', () => {
  const ok = gating.aggregateGate([
    { idx: 1, name: '甲', match: true, evidence: [], reason: '' },
    { idx: 2, name: '乙', match: true, evidence: [], reason: '' },
  ])
  assert.strictEqual(ok.match, true)
  assert.strictEqual(ok.checked, 2)
  const bad = gating.aggregateGate([
    { idx: 1, name: '甲', match: true, evidence: [], reason: '' },
    { idx: 2, name: '乙', match: false, evidence: [{ item: '第3题', verdict: '不符' }], reason: '第3题不符' },
  ])
  assert.strictEqual(bad.match, false)
  assert.strictEqual(bad.failed.length, 1)
  assert.strictEqual(bad.failed[0].idx, 2)
  assert.ok(bad.reason.includes('第3题不符'))
})
test('aggregateGate 空结果 fail-closed（match=false）', () => {
  assert.strictEqual(gating.aggregateGate([]).match, false)
})
test('gateStatus 映射 ready / matching_failed', () => {
  assert.strictEqual(gating.gateStatus({ match: true }), 'ready')
  assert.strictEqual(gating.gateStatus({ match: false }), 'matching_failed')
})

/* ================= 10. progress.js（P1-3 进度落库与恢复） ================= */
section('grader/progress.js')
const progressMod = require(path.join(ROOT, 'grader', 'progress.js'))

test('mergeProgress 保留其它阶段（gate）并覆盖 grading 字段', () => {
  const before = { gate: { match: true, checked: 2 } }
  const p1 = progressMod.mergeProgress(before, 'grading', { stage: 'grading', done: 0, total: 6 })
  assert.deepStrictEqual(p1.gate, { match: true, checked: 2 })
  assert.strictEqual(p1.grading.done, 0)
  const p2 = progressMod.mergeProgress(p1, 'grading', { done: 3 })
  assert.deepStrictEqual(p2.gate, { match: true, checked: 2 })
  assert.strictEqual(p2.grading.stage, 'grading') // 未覆盖的字段保留
  assert.strictEqual(p2.grading.done, 3)
  assert.strictEqual(p2.grading.total, 6)
  assert.strictEqual(p1.grading.done, 0) // 不可变，原对象不被改写
})
test('snapshot 计算百分比与标签；done 不超过 total', () => {
  const s = progressMod.snapshot({ progress: { grading: { stage: 'grading', done: 3, failed: 1, total: 6 } } })
  assert.strictEqual(s.percent, 50)
  assert.strictEqual(s.label, '3 / 6')
  assert.strictEqual(s.failed, 1)
  const over = progressMod.snapshot({ progress: { grading: { stage: 'grading', done: 9, total: 6 } } })
  assert.strictEqual(over.done, 6)
  assert.strictEqual(over.percent, 100)
})
test('snapshot 无进度/零总数时安全返回', () => {
  assert.strictEqual(progressMod.snapshot({}), null)
  assert.strictEqual(progressMod.snapshot({ progress: {} }), null)
  const zero = progressMod.snapshot({ progress: { grading: { stage: 'grading', done: 0, total: 0 } } })
  assert.strictEqual(zero.percent, 0)
  assert.strictEqual(zero.label, '')
})

/* ================= 11. roster.js + stats 名册缺交（P1-4） ================= */
section('grader/roster.js')
const rosterMod = require(path.join(ROOT, 'grader', 'roster.js'))

test('parseNames 按行/逗号切分、去空白去重', () => {
  assert.deepStrictEqual(rosterMod.parseNames('张三\n李四\n\n 王五 \n张三'), ['张三', '李四', '王五'])
  assert.deepStrictEqual(rosterMod.parseNames('张三,李四，王五、赵六；钱七,孙八'), ['张三', '李四', '王五', '赵六', '钱七', '孙八'])
  assert.deepStrictEqual(rosterMod.parseNames(''), [])
  assert.deepStrictEqual(rosterMod.parseNames(null), [])
})
test('absentCandidates 返回名册中未提交者（忽略空姓名、已提交、重复）', () => {
  const students = [{ name: '张三' }, { name: ' 李四 ' }, { name: null }, {}]
  assert.deepStrictEqual(rosterMod.absentCandidates(['张三', '李四', '王五', ''], students), ['王五'])
  assert.deepStrictEqual(rosterMod.absentCandidates([], students), [])
  assert.deepStrictEqual(rosterMod.absentCandidates(['张三'], []), ['张三'])
  assert.deepStrictEqual(rosterMod.absentCandidates(['张三', '张三'], []), ['张三'])
})

section('grader/stats.js · 名册缺交')
test('rowsToStudents 归一 DB 行（grading_result.questions）', () => {
  const rows = [
    { name: '张三', score: 5, total_score: 10, grading_result: { questions: [{ q: 1, correct: true, score: 5 }] } },
    { name: '李四', score: 0, total_score: 0, grading_result: null },
  ]
  const out = stats.rowsToStudents(rows)
  assert.deepStrictEqual(out[0], { name: '张三', score: 5, totalScore: 10, questions: [{ q: 1, correct: true, score: 5 }] })
  assert.deepStrictEqual(out[1].questions, [])
  assert.strictEqual(out[1].totalScore, 0)
})
test('summaryFromRows 缺交按 0 分计入分母（2 已判 + 2 缺交 → 25%）', () => {
  const rows = [
    { name: '张三', score: 5, total_score: 10, grading_result: { questions: [{ q: 1, correct: true, score: 5, standardAnswer: 'A' }, { q: 2, correct: false, score: 0, standardAnswer: 'C' }] } },
    { name: '李四', score: 5, total_score: 10, grading_result: { questions: [{ q: 1, correct: true, score: 5, standardAnswer: 'A' }] } },
  ]
  const s = stats.summaryFromRows(rows, ['缺交甲', '缺交乙'])
  assert.strictEqual(s.overallAccuracy, 0.25) // (5+5)/(10+10+10+10)
  assert.strictEqual(s.perQuestionStats[0].totalCount, 4) // 分母含 2 名缺交
})
test('summaryFromRows 缺交名单里的已提交学生不重复计入', () => {
  const rows = [{ name: '张三', score: 10, total_score: 10, grading_result: { questions: [] } }]
  const s = stats.summaryFromRows(rows, ['张三'])
  assert.strictEqual(s.overallAccuracy, 1)
  assert.strictEqual(s.perQuestionStats.length, 0)
})
test('summaryFromRows 空数据安全返回', () => {
  assert.strictEqual(stats.summaryFromRows([], ['x']).overallAccuracy, 0)
  assert.strictEqual(stats.summaryFromRows(null, []).overallAccuracy, 0)
})

/* ================= 12. review.js（P1-5 人工复核） ================= */
section('grader/review.js')
const reviewMod = require(path.join(ROOT, 'grader', 'review.js'))

test('reviewReasons 覆盖 判分失败/异常/姓名待确认/缺姓名/分数不一致', () => {
  assert.deepStrictEqual(reviewMod.reviewReasons({ grading_status: 'failed' }).map((r) => r.code), ['failed'])
  assert.deepStrictEqual(reviewMod.reviewReasons({ grading_status: 'pending', error_summary: '取图失败' }).map((r) => r.code), ['error'])
  assert.deepStrictEqual(
    reviewMod.reviewReasons({ grading_status: 'graded', name: '李柯', name_confidence: 'low', grading_result: { score: 5, questions: [{ q: 1, score: 5 }] } }).map((r) => r.code),
    ['name'])
  assert.deepStrictEqual(
    reviewMod.reviewReasons({ grading_status: 'graded', name: null, name_confidence: 'high', grading_result: { score: 0, questions: [] } }).map((r) => r.code),
    ['noname'])
  assert.deepStrictEqual(
    reviewMod.reviewReasons({ grading_status: 'graded', name: '李柯', name_confidence: 'high', grading_result: { score: 9, questions: [{ q: 1, score: 5 }, { q: 2, score: 0 }] } }).map((r) => r.code),
    ['sum'])
})
test('reviewReasons 干净学生为空；reviewList 只保留需复核者（按 idx 升序）', () => {
  const clean = { idx: 1, grading_status: 'graded', name: '张三', name_confidence: 'high', grading_result: { score: 5, questions: [{ q: 1, score: 5 }] } }
  assert.deepStrictEqual(reviewMod.reviewReasons(clean), [])
  const dirty = { idx: 3, grading_status: 'graded', name: '李柯', name_confidence: 'low', grading_result: { score: 5, questions: [] } }
  const failed = { idx: 2, grading_status: 'failed' }
  assert.deepStrictEqual(reviewMod.reviewList([dirty, clean, failed]).map((s) => s.idx), [2, 3])
})
test('applyQuestionScores 按逐题编辑重算总分与对错，不可变', () => {
  const result = {
    score: 5, totalScore: 10,
    questions: [
      { q: 1, correct: true, score: 5, studentAnswer: 'A', standardAnswer: 'A' },
      { q: 2, correct: false, score: 0, studentAnswer: 'B', standardAnswer: 'C' },
    ],
  }
  const next = reviewMod.applyQuestionScores(result, [{ score: 3, correct: true }, { score: 4, correct: true }])
  assert.strictEqual(next.score, 7)
  assert.strictEqual(next.questions[0].score, 3)
  assert.strictEqual(next.questions[1].correct, true)
  assert.strictEqual(next.totalScore, 10) // 满分不变
  assert.strictEqual(result.score, 5) // 原对象不被改写
  assert.strictEqual(result.questions[1].score, 0)
})
test('applyQuestionScores 缺省编辑保留原值、负分归零', () => {
  const result = { score: 2, totalScore: 4, questions: [{ q: 1, correct: true, score: 2 }, { q: 2, correct: true, score: 0 }] }
  const next = reviewMod.applyQuestionScores(result, [{}, { score: -1 }])
  assert.strictEqual(next.questions[0].score, 2)
  assert.strictEqual(next.questions[1].score, 0)
  assert.strictEqual(next.questions[1].correct, false)
  assert.strictEqual(next.score, 2)
})
test('classSummary 汇总含缺交并带定稿元信息', () => {
  const rows = [
    { name: '张三', grading_status: 'graded', score: 5, total_score: 10, grading_result: { questions: [{ q: 1, score: 5, correct: true, standardAnswer: 'A' }] } },
    { name: '李四', grading_status: 'graded', score: 5, total_score: 10, grading_result: { questions: [{ q: 1, score: 5, correct: true, standardAnswer: 'A' }] } },
    { name: '待判', grading_status: 'pending', score: null, total_score: null },
  ]
  const s = reviewMod.classSummary(rows, ['缺交甲', '缺交乙'], '2026-10-27T01:00:00Z')
  assert.strictEqual(s.overallAccuracy, 0.25) // 10 / 40
  assert.strictEqual(s.gradedCount, 2)
  assert.strictEqual(s.absentCount, 2)
  assert.strictEqual(s.ungradedCount, 1) // 待判 1 人未计入
  assert.strictEqual(s.finalizedAt, '2026-10-27T01:00:00Z')
  assert.ok(Array.isArray(s.perQuestionStats) && s.perQuestionStats.length === 1)
})

async function runProgressAsyncTests() {
  const tests = []
  const atest = (name, fn) => tests.push({ name, fn })

  atest('createProgressSaver：在途期间的多次 push 合并为一次补写，最终值不丢', async () => {
    const calls = []
    const saver = progressMod.createProgressSaver(async (p) => {
      calls.push(p.done)
      await new Promise((r) => setTimeout(r, 10))
    })
    saver.push({ done: 1 })
    saver.push({ done: 2 })
    saver.push({ done: 3 })
    await saver.flush()
    assert.deepStrictEqual(calls, [1, 3]) // 第一次立即写，其余合并为最新值
  })

  atest('createProgressSaver：串行化写，不并发、不乱序', async () => {
    let concurrent = 0
    let maxConcurrent = 0
    const seen = []
    const saver = progressMod.createProgressSaver(async (p) => {
      concurrent++
      maxConcurrent = Math.max(maxConcurrent, concurrent)
      seen.push(p.done)
      await new Promise((r) => setTimeout(r, 5))
      concurrent--
    })
    for (let i = 1; i <= 6; i++) saver.push({ done: i })
    await saver.flush()
    assert.strictEqual(maxConcurrent, 1)
    assert.strictEqual(seen[0], 1)
    assert.strictEqual(seen[seen.length - 1], 6) // 末值必定落库
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i] > seen[i - 1], '写入顺序非单调: ' + seen.join(','))
  })

  atest('createProgressSaver：saveFn 失败不阻断后续写入', async () => {
    let n = 0
    const saver = progressMod.createProgressSaver(async () => {
      n++
      if (n === 1) throw new Error('network')
    })
    saver.push({ done: 1 })
    await saver.flush()
    saver.push({ done: 2 })
    await saver.flush()
    assert.strictEqual(n, 2)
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

async function runGatingAsyncTests() {
  const tests = []
  const atest = (name, fn) => tests.push({ name, fn })

  function makeGateAdapters(responder) {
    const st = { calls: [], modelCalls: 0 }
    return {
      st,
      storage: { imageUrl: (p) => '/api/files/' + p },
      llm: {
        async listModels() { st.modelCalls++; return [{ id: 'mock-model' }] },
        async chatStream({ model, messages }) {
          st.calls.push({ model, messages })
          return responder(messages)
        },
      },
    }
  }
  const gateJson = (match, reason) => JSON.stringify({
    match,
    evidence: match ? [] : [{ item: '第3题', answerKey: 'B', examPaper: '内容不同', verdict: '不符' }],
    reason,
  })
  const fetchOk = async (url) => 'data:' + url

  atest('runGate：29 人任务抽样 3 人，全部一致 → ready', async () => {
    const adapters = makeGateAdapters(() => gateJson(true, '一致'))
    const fetched = []
    const agg = await gating.runGate({
      adapters, task: GATE_TASK, students: makeStudents(29),
      fetchImageAsDataUrl: async (url) => { fetched.push(url); return fetchOk(url) },
      model: 'mock-model',
    })
    assert.strictEqual(agg.match, true)
    assert.strictEqual(agg.checked, 3)
    assert.strictEqual(adapters.st.calls.length, 3)
    assert.strictEqual(fetched.length, 3 * 3) // 每人 2 张答案图 + 1 张试卷图
    const hwUrls = adapters.st.calls.map((c) =>
      c.messages[1].content.filter((x) => x.type === 'image_url').pop().image_url.url)
    assert.ok(hwUrls.some((u) => u.includes('hw/1.jpg')))
    assert.ok(hwUrls.some((u) => u.includes('hw/15.jpg')))
    assert.ok(hwUrls.some((u) => u.includes('hw/29.jpg')))
    const firstImgs = adapters.st.calls[0].messages[1].content
      .filter((c) => c.type === 'image_url').map((c) => c.image_url.url)
    assert.deepStrictEqual(firstImgs.slice(0, 2), ['data:/api/files/std/a.jpg', 'data:/api/files/std/b.jpg'])
  })

  atest('runGate：一人不符 → matching_failed，failed 明细带 idx 与证据', async () => {
    const adapters = makeGateAdapters((messages) => {
      const hw = messages[1].content.filter((c) => c.type === 'image_url').pop().image_url.url
      return hw.includes('hw/15.jpg') ? gateJson(false, '第3题不符') : gateJson(true, '一致')
    })
    const agg = await gating.runGate({
      adapters, task: GATE_TASK, students: makeStudents(29),
      fetchImageAsDataUrl: fetchOk, model: 'mock-model',
    })
    assert.strictEqual(agg.match, false)
    assert.strictEqual(agg.checked, 3)
    assert.strictEqual(gating.gateStatus(agg), 'matching_failed')
    assert.strictEqual(agg.failed.length, 1)
    assert.strictEqual(agg.failed[0].idx, 15)
    assert.strictEqual(agg.failed[0].evidence.length, 1)
    assert.ok(agg.reason.includes('第3题不符'))
  })

  atest('runGate：LLM 异常按不符处理（fail-closed）且原因可见', async () => {
    const adapters = makeGateAdapters(() => { throw new Error('上游 502') })
    const agg = await gating.runGate({
      adapters, task: GATE_TASK, students: makeStudents(2),
      fetchImageAsDataUrl: fetchOk, model: 'mock-model',
    })
    assert.strictEqual(agg.match, false)
    assert.ok(agg.reason.includes('上游 502'))
  })

  atest('runGate：缺标准答案图 / 无学生 → 明确报错', async () => {
    const adapters = makeGateAdapters(() => gateJson(true, ''))
    await assert.rejects(
      () => gating.runGate({ adapters, task: { standardAnswerImages: [] }, students: makeStudents(2), fetchImageAsDataUrl: fetchOk, model: 'mock-model' }),
      /标准答案图/)
    await assert.rejects(
      () => gating.runGate({ adapters, task: GATE_TASK, students: [], fetchImageAsDataUrl: fetchOk, model: 'mock-model' }),
      /学生/)
  })

  atest('runGate：模型列表为空 → 抛错（未配 Key）', async () => {
    const adapters = {
      storage: { imageUrl: (p) => '/f/' + p },
      llm: { async listModels() { return [] }, async chatStream() { return '{}' } },
    }
    await assert.rejects(
      () => gating.runGate({ adapters, task: GATE_TASK, students: makeStudents(2), fetchImageAsDataUrl: fetchOk }),
      /没有可用模型/)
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

async function runGradingAsyncTests() {
  const tests = []
  const atest = (name, fn) => tests.push({ name, fn })

  function makeMockAdapters(responder) {
    const st = { chatCalls: 0, modelCalls: 0, calls: [] }
    return {
      st,
      llm: {
        async listModels() { st.modelCalls++; return [{ id: 'mock-model', supportsImages: true }] },
        async chatStream({ model, messages }) {
          st.chatCalls++
          st.calls.push({ model, messages })
          return responder(messages)
        },
      },
    }
  }
  const okJson = (name) => JSON.stringify({
    name, nameConfidence: 'high',
    questions: [{ q: 1, correct: true, score: 2, studentAnswer: 'A', standardAnswer: 'A', comment: '' }],
    score: 2, totalScore: 2, summary: 'ok',
  })
  const fetchOk = async (p) => 'data:image/jpeg;base64,' + p

  atest('gradeStudent 单生：取图顺序 答案→姓名→作业，messages 图片顺序一致', async () => {
    const adapters = makeMockAdapters(() => okJson('李柯'))
    const fetched = []
    const deps = grading.createGradingDeps({
      adapters, task: GRADE_TASK, model: 'mock-model',
      fetchImageAsDataUrl: async (p) => { fetched.push(p); return fetchOk(p) },
    })
    const result = await deps.gradeStudent(GRADE_STUS[1])
    assert.deepStrictEqual(fetched, ['std/a.jpg', 'std/b.jpg', 'name/2.jpg', 'hw/2a.jpg'])
    const imgs = adapters.st.calls[0].messages[1].content
      .filter((c) => c.type === 'image_url').map((c) => c.image_url.url)
    assert.deepStrictEqual(imgs, ['data:image/jpeg;base64,std/a.jpg', 'data:image/jpeg;base64,std/b.jpg',
      'data:image/jpeg;base64,name/2.jpg', 'data:image/jpeg;base64,hw/2a.jpg'])
    assert.strictEqual(result.name, '李柯')
    assert.strictEqual(adapters.st.modelCalls, 0) // 指定 model 不查列表
  })

  atest('gradeStudent 经 adapters.storage.imageUrl 解析取图 URL', async () => {
    // 回归：曾把存储路径直接 fetch（浏览器按相对路径请求 → 404），真实链路必须过 imageUrl
    const adapters = makeMockAdapters(() => okJson('X'))
    adapters.storage = { imageUrl: (p) => 'https://signed.example/' + p }
    const seen = []
    const deps = grading.createGradingDeps({
      adapters, task: { taskId: 't', standardAnswerImages: [{ index: 1, path: 'std/a.jpg' }] },
      fetchImageAsDataUrl: async (u) => { seen.push(u); return 'data:image/jpeg;base64,' + u },
      model: 'mock-model',
    })
    await deps.gradeStudent({ idx: 1, name: '甲', name_source: 'text', homework_image_paths: ['hw/1.jpg'] })
    assert.deepStrictEqual(seen, ['https://signed.example/std/a.jpg', 'https://signed.example/hw/1.jpg'])
  })

  atest('集成：29 人端到端 done=29/failed=0，逐生落库 patch 完整', async () => {
    const students = []
    for (let i = 1; i <= 29; i++) {
      students.push({ idx: i, name: '学生' + i, name_source: 'text', homework_image_paths: ['hw/' + i + '.jpg'], grading_status: 'pending' })
    }
    const adapters = makeMockAdapters(() => okJson('学生X'))
    const fetched = []
    const doneIdxs = []
    const patches = []
    const out = await worker.gradeTask(
      { taskId: GRADE_TASK.taskId, students: grading.toWorkerStudents(students) },
      grading.createGradingDeps({
        adapters, task: GRADE_TASK,
        fetchImageAsDataUrl: async (p) => { fetched.push(p); return fetchOk(p) },
        concurrency: 3, maxRetries: 2, sleep: () => Promise.resolve(),
        onProgress: () => {},
        onStudentDone: (s, r) => {
          doneIdxs.push(s.idx)
          patches.push(grading.studentPatchFromResult(s, r, '2026-10-18T20:00:00'))
        },
      })
    )
    assert.strictEqual(out.total, 29)
    assert.strictEqual(out.done, 29)
    assert.strictEqual(out.failed, 0)
    assert.strictEqual(fetched.length, 29 * 3) // 2 答案图 + 1 作业图/人
    const counts = {}
    fetched.forEach((p) => { counts[p] = (counts[p] || 0) + 1 })
    assert.strictEqual(counts['std/a.jpg'], 29)
    assert.strictEqual(counts['std/b.jpg'], 29)
    assert.strictEqual(counts['hw/1.jpg'], 1)
    assert.strictEqual(adapters.st.chatCalls, 29)
    assert.strictEqual(adapters.st.calls[0].model, 'mock-model')
    assert.strictEqual(adapters.st.modelCalls, 1) // 模型只解析一次（池内复用）
    assert.deepStrictEqual(doneIdxs.sort((a, b) => a - b),
      Array.from({ length: 29 }, (_, i) => i + 1))
    assert.strictEqual(patches.length, 29)
    patches.forEach((p) => {
      assert.strictEqual(p.grading_status, 'graded')
      assert.strictEqual(p.score, 2)
      assert.strictEqual(p.total_score, 2)
      assert.strictEqual(p.graded_at, '2026-10-18T20:00:00')
      assert.ok(p.grading_result && p.grading_result.summary === 'ok')
    })
  })

  atest('集成：校验失败学生重判后仍败 → failed=1、调用≥3 次、其余不阻塞', async () => {
    const students = [
      { idx: 1, name: '甲', name_source: 'text', homework_image_paths: ['hw/1.jpg'], grading_status: 'pending' },
      { idx: 2, name: '乙', name_source: 'text', homework_image_paths: ['hw/2.jpg'], grading_status: 'pending' },
    ]
    let callsFor1 = 0
    const adapters = makeMockAdapters((messages) => {
      const imgs = messages[1].content.filter((c) => c.type === 'image_url').map((c) => c.image_url.url)
      if (imgs.some((u) => u.includes('hw/1.jpg'))) {
        callsFor1++
        // score 99 与逐题得分和 0 不一致 → 校验失败 → worker 重判
        return JSON.stringify({ name: '甲', nameConfidence: 'high', questions: [], score: 99, totalScore: 2, summary: 'bad' })
      }
      return okJson('乙')
    })
    const patches = []
    const out = await worker.gradeTask(
      { taskId: 't-bad', students: grading.toWorkerStudents(students) },
      grading.createGradingDeps({
        adapters, task: GRADE_TASK, fetchImageAsDataUrl: fetchOk,
        concurrency: 2, maxRetries: 2, sleep: () => Promise.resolve(),
        onStudentDone: (s) => { patches.push(s.idx) },
      })
    )
    assert.strictEqual(out.done, 1)
    assert.strictEqual(out.failed, 1)
    assert.ok(callsFor1 >= 3, '失败学生应重判至 3 次: ' + callsFor1)
    assert.deepStrictEqual(patches, [2])
  })

  atest('集成：断点续判 —— 已 graded 学生跳过（skipped=1）', async () => {
    const students = [
      { idx: 1, name: '甲', name_source: 'text', homework_image_paths: ['hw/1.jpg'], grading_status: 'graded' },
      { idx: 2, name: '乙', name_source: 'text', homework_image_paths: ['hw/2.jpg'], grading_status: 'pending' },
    ]
    const adapters = makeMockAdapters(() => okJson('乙'))
    const patches = []
    const out = await worker.gradeTask(
      { taskId: 't-resume', students: grading.toWorkerStudents(students) },
      grading.createGradingDeps({
        adapters, task: GRADE_TASK, fetchImageAsDataUrl: fetchOk,
        concurrency: 2, maxRetries: 1, sleep: () => Promise.resolve(),
        onStudentDone: (s) => { patches.push(s.idx) },
      })
    )
    assert.strictEqual(out.skipped, 1)
    assert.strictEqual(out.done, 1)
    assert.deepStrictEqual(patches, [2])
    assert.strictEqual(adapters.st.chatCalls, 1)
  })

  atest('集成：createGradingDeps.validate 复用 GraderValidate 口径（缺题拒绝）', async () => {
    const adapters = makeMockAdapters(() => okJson('X'))
    const deps = grading.createGradingDeps({ adapters, task: GRADE_TASK, expectedQuestions: [1, 2], expectedTotal: 4 })
    const bad = { name: 'x', questions: [{ q: 1, correct: true, score: 2 }], score: 2, totalScore: 4 }
    const r = deps.validate(bad, { idx: 1 })
    assert.strictEqual(r.ok, false)
    assert.ok(r.errors.some((e) => e.includes('缺少题目')))
  })

  atest('集成：无任何图片的学生直接抛错（不调用 LLM）', async () => {
    const adapters = makeMockAdapters(() => okJson('X'))
    const deps = grading.createGradingDeps({
      adapters, task: { taskId: 't0', standardAnswerImages: [] },
      fetchImageAsDataUrl: fetchOk, model: 'mock-model',
    })
    await assert.rejects(() => deps.gradeStudent({ idx: 9, name: '空', name_source: 'text', homework_image_paths: [] }), /没有可用图片/)
    assert.strictEqual(adapters.st.chatCalls, 0)
  })

  atest('集成：模型未收到图片（空题目+图片无法识别）时给出可诊断错误', async () => {
    // 实测样本：deepseek-v4-pro 无视觉能力，图片被静默丢弃后的返回
    const noVision = JSON.stringify({
      name: '(待识别)', nameConfidence: 'low', questions: [], score: 0, totalScore: 0,
      summary: '图片无法识别，无法批改该生作业，请重新上传清晰图片。',
    })
    const adapters = makeMockAdapters(() => noVision)
    const deps = grading.createGradingDeps({
      adapters, task: GRADE_TASK, fetchImageAsDataUrl: fetchOk, model: 'deepseek-v4-pro',
    })
    await assert.rejects(() => deps.gradeStudent(GRADE_STUS[0]), /不支持多模态/)
  })

  atest('集成：listModels 为空时抛错（自部署未配 Key）', async () => {
    const adapters = { llm: { async listModels() { return [] }, async chatStream() { return '{}' } } }
    const deps = grading.createGradingDeps({ adapters, task: GRADE_TASK, fetchImageAsDataUrl: fetchOk })
    await assert.rejects(() => deps.gradeStudent(GRADE_STUS[0]), /没有可用模型/)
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

/* ================= 视图模块契约（views/，P2-2 拆分后） ================= */
section('views/（视图模块契约）')

test('三个视图模块暴露 app.js 依赖的 API', () => {
  const absent = require(path.join(ROOT, 'views', 'absent.js'))
  const review = require(path.join(ROOT, 'views', 'review.js'))
  const report = require(path.join(ROOT, 'views', 'report.js'))
  for (const fn of ['init', 'bind', 'render', 'startAbsentFlow', 'maybeConfirmAbsent']) {
    assert.strictEqual(typeof absent[fn], 'function', 'AbsentView 缺 ' + fn)
  }
  for (const fn of ['init', 'render', 'finalize', 'patchFrom']) {
    assert.strictEqual(typeof review[fn], 'function', 'ReviewView 缺 ' + fn)
  }
  for (const fn of ['init', 'bind', 'render', 'open']) {
    assert.strictEqual(typeof report[fn], 'function', 'ReportView 缺 ' + fn)
  }
})
test('视图模块未 init 时调用渲染会明确报错（不静默失败）', () => {
  const review = require(path.join(ROOT, 'views', 'review.js'))
  assert.throws(() => review.render({}, []), /未初始化/)
})
test('视图模块 init 返回自身 API（可链式 init(...).bind()）', () => {
  const report = require(path.join(ROOT, 'views', 'report.js'))
  const host = { $: () => null }
  assert.strictEqual(report.init(host), report)
})

/* ================= ui/lightbox.js（图片放大查看） ================= */
section('ui/lightbox.js（图片放大查看）')
const lightbox = require(path.join(ROOT, 'ui', 'lightbox.js'))

// DOM-like 夹具：只实现灯箱读取的属性/方法，纯逻辑可单测，不依赖浏览器
function zoomEl(attrs, src) {
  return {
    src: src || '',
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null
    },
  }
}

test('灯箱模块暴露全部 API', () => {
  for (const fn of ['collectGroup', 'zoomSrc', 'open', 'close', 'step', 'isOpen', 'bind']) {
    assert.strictEqual(typeof lightbox[fn], 'function', 'UiLightbox 缺 ' + fn)
  }
})
test('collectGroup 按 DOM 顺序生成图片组，并定位被点击的那张', () => {
  const els = [
    zoomEl({ 'data-zoom-src': '/f/name.jpg', 'data-zoom-caption': '1. 甲 · 姓名图' }),
    zoomEl({ 'data-zoom-src': '/f/hw1.jpg', 'data-zoom-caption': '1. 甲 · 作业图 1 / 2' }),
    zoomEl({ 'data-zoom-src': '/f/hw2.jpg', 'data-zoom-caption': '1. 甲 · 作业图 2 / 2' }),
  ]
  const g = lightbox.collectGroup(els, els[1])
  assert.strictEqual(g.items.length, 3)
  assert.strictEqual(g.index, 1, '点第 2 张应打开第 2 张')
  assert.strictEqual(g.items[0].src, '/f/name.jpg')
  assert.strictEqual(g.items[2].caption, '1. 甲 · 作业图 2 / 2')
})
test('未加载出地址的图片被跳过，index 仍指向被点击的图', () => {
  const els = [zoomEl({}, ''), zoomEl({}, '/f/hw1.jpg'), zoomEl({}, '/f/hw2.jpg')]
  const g = lightbox.collectGroup(els, els[2])
  assert.strictEqual(g.items.length, 2, '懒加载未完成的图不应进入灯箱')
  assert.strictEqual(g.index, 1, '过滤空白图后仍应是第 2 项')
})
test('data-zoom-src 优先于 img.src，缺省 caption 自动编号', () => {
  const el = zoomEl({ 'data-zoom-src': '/f/final.jpg' }, '/f/old.jpg')
  assert.strictEqual(lightbox.zoomSrc(el), '/f/final.jpg')
  const g = lightbox.collectGroup([el, zoomEl({}, '/f/b.jpg')], el)
  assert.strictEqual(g.items[0].src, '/f/final.jpg')
  assert.strictEqual(g.items[1].caption, '图片 2 / 2')
})
test('空组与空地址不会打开灯箱', () => {
  assert.deepStrictEqual(lightbox.collectGroup([], null), { items: [], index: 0 })
  assert.deepStrictEqual(lightbox.collectGroup([zoomEl({}, '')], null), { items: [], index: 0 })
})
test('复核行把姓名图放在姓名旁，且带可放大标记', () => {
  globalThis.GraderReview = require(path.join(ROOT, 'grader', 'review.js'))
  const review = require(path.join(ROOT, 'views', 'review.js'))
  let html = ''
  const box = {
    set innerHTML(v) { html = v }, get innerHTML() { return html },
    classList: { remove() {}, add() {} },
  }
  let hydrated = ''
  review.init({
    $: (sel) => sel === '#reviewBox' ? box : null,
    $$: () => [],
    escapeHtml: (s) => String(s == null ? '' : s),
    toast() {}, db() { return {} }, currentTask() { return null }, openTask() {},
    hydrateImages(scope) { hydrated = scope },
  })
  const s = {
    idx: 1, name: '李名涛', grading_status: 'graded', name_confidence: 'low',
    name_image_path: 'files/tasks/t/students/1/name.jpg',
    grading_result: { score: 30, questions: [{ score: 30 }] },
    score: 30, total_score: 38,
  }
  review.render({ status: 'ready', task_id: 't' }, [s])
  assert(/<span class="rv-who"><img[^>]*><span class="rv-name">/.test(html), '姓名图未紧贴姓名')
  assert(/class="rv-thumb zoomable"/.test(html), '缺少姓名图缩略图')
  assert(/data-zoom="1"/.test(html), '姓名图没有放大标记')
  assert(/data-zoom-group="review-1"/.test(html), '缺少分组标记')
  assert(/data-src="files\/tasks\/t\/students\/1\/name\.jpg"/.test(html), '姓名图地址未写入')
  assert(/data-zoom-caption="1\. 李名涛 · 姓名图"/.test(html), '缺少说明文字')
  assert.strictEqual(hydrated, '#reviewBox', '渲染后未触发图片懒加载')
})
test('无姓名图时复核行给出占位，不产生可点开的元素', () => {
  const review = require(path.join(ROOT, 'views', 'review.js'))
  let html = ''
  const box = {
    set innerHTML(v) { html = v }, get innerHTML() { return html },
    classList: { remove() {}, add() {} },
  }
  review.init({
    $: (sel) => sel === '#reviewBox' ? box : null,
    $$: () => [], escapeHtml: (s) => String(s == null ? '' : s),
    toast() {}, db() { return {} }, currentTask() { return null }, openTask() {},
    hydrateImages() {},
  })
  review.render({ status: 'ready', task_id: 't' }, [{
    idx: 2, name: '黄贝贝', grading_status: 'graded', name_confidence: 'low',
    grading_result: { score: 40, questions: [{ score: 40 }] }, score: 40, total_score: 40,
  }])
  assert(/rv-thumb-empty/.test(html), '缺少无图占位')
  assert(!/data-zoom="1"/.test(html), '无图时不应出现可放大元素')
})

/* ================= 设置（P4-1） ================= */
section('grader/settings.js（设置与凭据掩码）')
const settingsMod = require(path.join(ROOT, 'grader', 'settings.js'))

test('maskKey 只露首尾，中间掩码；短 Key 全掩码；空值给占位', () => {
  assert.strictEqual(settingsMod.maskKey('sk-abcdefghijklmnopqrstuvwx'), 'sk-a…uvwx')
  assert.strictEqual(settingsMod.maskKey('sk-short'), '••••••')
  assert.strictEqual(settingsMod.maskKey(''), '（未设置）')
  assert.strictEqual(settingsMod.maskKey(null), '（未设置）')
})

test('validateSettings 接受合法配置', () => {
  const r = settingsMod.validateSettings({
    llm: { base: 'https://api.openai.com/v1', model: 'gpt-4o', apiKey: 'sk-1234567890abcdef' },
    grading: { concurrency: 3, maxRetries: 3, baseDelayMs: 1000 },
  })
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors))
  assert.deepStrictEqual(r.errors, [])
})

test('validateSettings 拦截非法端点/模型/并发/重试/退避', () => {
  const r = settingsMod.validateSettings({
    llm: { base: 'ftp://x', model: 'gpt 4o', apiKey: 'short' },
    grading: { concurrency: 99, maxRetries: -1, baseDelayMs: 5 },
  })
  assert.strictEqual(r.ok, false)
  const fields = r.errors.map((e) => e.field)
  for (const f of ['llm.base', 'llm.model', 'llm.apiKey', 'grading.concurrency', 'grading.maxRetries', 'grading.baseDelayMs']) {
    assert.ok(fields.includes(f), '缺少字段错误：' + f + ' → ' + JSON.stringify(fields))
  }
})

test('mergeSettings：空 Key 表示不改；clearApiKey 才清除', () => {
  const cur = { llm: { base: 'https://a/v1', model: 'm1', apiKey: 'sk-original-key' }, grading: { concurrency: 3 } }
  const m1 = settingsMod.mergeSettings(cur, { llm: { base: 'https://b/v1', apiKey: '' } })
  assert.strictEqual(m1.next.llm.apiKey, 'sk-original-key')
  assert.strictEqual(m1.next.llm.base, 'https://b/v1')
  assert.ok(m1.changed.includes('llm.base'))
  const m2 = settingsMod.mergeSettings(cur, { llm: { apiKey: 'sk-new-key-123' } })
  assert.strictEqual(m2.next.llm.apiKey, 'sk-new-key-123')
  const m3 = settingsMod.mergeSettings(cur, { llm: { clearApiKey: true } })
  assert.strictEqual(m3.next.llm.apiKey, '')
  assert.ok(m3.changed.includes('llm.apiKey'))
})

test('mergeSettings：grading 缺省字段不覆盖（部分更新）', () => {
  const cur = { llm: { base: 'x', model: 'm', apiKey: '' }, grading: { concurrency: 3, maxRetries: 3, baseDelayMs: 1000 } }
  const m = settingsMod.mergeSettings(cur, { grading: { concurrency: 5 } })
  assert.strictEqual(m.next.grading.concurrency, 5)
  assert.strictEqual(m.next.grading.maxRetries, 3)
  assert.strictEqual(m.next.grading.baseDelayMs, 1000)
})

test('applyGradingConfig 把判分参数写回配置（不可变）', () => {
  const cfg = { mode: 'selfhost', grading: { concurrency: 3, maxRetries: 3, baseDelayMs: 1000 } }
  const next = settingsMod.applyGradingConfig(cfg, { concurrency: 5, maxRetries: 2 })
  assert.strictEqual(next.grading.concurrency, 5)
  assert.strictEqual(next.grading.maxRetries, 2)
  assert.strictEqual(next.grading.baseDelayMs, 1000)
  assert.strictEqual(cfg.grading.concurrency, 3) // 原对象不变
})

test('describeSources 区分「设置文件」与「环境变量」来源', () => {
  const withFile = settingsMod.describeSources({ llm: { base: 'https://x/v1' } }, { llm: { base: 'https://env/v1' } })
  assert.strictEqual(withFile.llm.base, 'settings')
  const envOnly = settingsMod.describeSources({}, { llm: { base: 'https://env/v1' } })
  assert.strictEqual(envOnly.llm.base, 'env')
})

test('publicView 永不返回明文 Key', () => {
  const v = settingsMod.publicView({ llm: { base: 'https://x/v1', model: 'm', apiKey: 'sk-supersecret-1234' }, grading: { concurrency: 3 } })
  assert.strictEqual(JSON.stringify(v).indexOf('sk-supersecret'), -1, '明文 Key 泄漏')
  assert.strictEqual(v.llm.apiKeyMasked, 'sk-s…1234')
  assert.strictEqual(v.llm.apiKeySet, true)
})

/* ================= 班级学情报告（P2-1） ================= */
// 夹具：2 人已判（张三 5/10、李四 10/10）+ 1 人未判 + 1 人缺交（按 0 分计入分母）
const REPORT_ROWS = [
  {
    idx: 1, name: '张三', grading_status: 'graded', score: 5, total_score: 10,
    grading_result: {
      questions: [
        { q: 1, score: 5, correct: true, studentAnswer: 'A', standardAnswer: 'A' },
        { q: 2, score: 0, correct: false, studentAnswer: 'C', standardAnswer: 'B' },
      ],
    },
  },
  {
    idx: 2, name: '李四', grading_status: 'graded', score: 10, total_score: 10,
    grading_result: {
      questions: [
        { q: 1, score: 5, correct: true, studentAnswer: 'A', standardAnswer: 'A' },
        { q: 2, score: 5, correct: true, studentAnswer: 'B', standardAnswer: 'B' },
      ],
    },
  },
  { idx: 3, name: '王五', grading_status: 'pending', score: null, total_score: null, grading_result: null },
]
const REPORT_ABSENT = ['缺交甲']

function runReportTests() {
  section('grader/report.js（班级学情报告）')
  const reportMod = require(path.join(ROOT, 'grader', 'report.js'))
  const tests = []
  const atest = (name, fn) => tests.push({ name, fn })
  const build = (rows, absent) => reportMod.buildReport(rows || REPORT_ROWS, absent || REPORT_ABSENT, {
    taskId: '本地测试班_第1次作业_20261027', className: '本地测试班', hwCount: 1,
    generatedAt: '2026-10-27T01:30:00.000Z',
  })

  atest('buildReport 人数构成：已判/未判/缺交/名单总数/统计人数', () => {
    const r = build()
    assert.deepStrictEqual(r.counts, { submitted: 3, graded: 2, absent: 1, ungraded: 1, total: 4, counted: 3 })
  })

  atest('buildReport 正确率：未判不计入分母，缺交按 0 分计入（15/30=50.0%）', () => {
    const r = build()
    assert.strictEqual(r.overall.accuracy, 0.5)
    assert.strictEqual(r.overall.accuracyPercent, '50.0%')
    assert.strictEqual(r.overall.fullScore, 10)
    assert.strictEqual(r.overall.avgScore, 7.5) // 已判学生均分（5+10）/2
    assert.strictEqual(r.overall.maxScore, 10)
    assert.strictEqual(r.overall.minScore, 5)
    assert.strictEqual(r.overall.passRate, 0.3333) // 及格（≥60%）：仅李四，分母含缺交
  })

  atest('buildReport 逐题错误率降序，错误名单含缺交学生', () => {
    const r = build()
    assert.strictEqual(r.perQuestion.length, 2)
    assert.strictEqual(r.perQuestion[0].q, 2)
    assert.strictEqual(r.perQuestion[0].correctCount, 1)
    assert.strictEqual(r.perQuestion[0].totalCount, 3)
    assert.strictEqual(r.perQuestion[0].errorRate, 0.6667)
    assert.deepStrictEqual(r.perQuestion[0].wrongNames, ['张三', '缺交甲'])
    assert.strictEqual(r.perQuestion[1].q, 1)
    assert.strictEqual(r.perQuestion[1].errorRate, 0.3333)
  })

  atest('buildReport 需重讲题=错误率≥50%，关注题=30%~50%', () => {
    const r = build()
    assert.deepStrictEqual(r.hardQuestions.map((x) => x.q), [2])
    assert.deepStrictEqual(r.perQuestion.map((x) => x.level), ['hard', 'watch'])
  })

  atest('buildReport 薄弱学生：正确率<60%，带失分题号', () => {
    const r = build()
    assert.strictEqual(r.weakStudents.length, 1)
    const w = r.weakStudents[0]
    assert.strictEqual(w.name, '张三')
    assert.strictEqual(w.score, 5)
    assert.strictEqual(w.accuracy, 0.5)
    assert.deepStrictEqual(w.wrongQs, [2])
  })

  atest('buildReport 常见错误沿用统计口径（含标准答案与错误名单）', () => {
    const r = build()
    const hit = r.commonErrors.filter((x) => x.indexOf('第2题') > -1)[0]
    assert.ok(hit, '缺少第2题常见错误: ' + JSON.stringify(r.commonErrors))
    assert.ok(hit.indexOf('标准答案「B」') > -1, hit)
    assert.ok(hit.indexOf('张三') > -1 && hit.indexOf('缺交甲') > -1, hit)
  })

  atest('buildReport 全对：无重讲题、无薄弱学生、逐题错误率 0', () => {
    const r = build([REPORT_ROWS[1]], [])
    assert.deepStrictEqual(r.hardQuestions, [])
    assert.deepStrictEqual(r.weakStudents, [])
    assert.strictEqual(r.overall.accuracy, 1)
    assert.ok(r.perQuestion.every((x) => x.errorRate === 0 && x.level === 'ok'))
  })

  atest('buildReport 空数据不崩：计数归零、数组为空', () => {
    const r = build([], [])
    assert.deepStrictEqual(r.counts, { submitted: 0, graded: 0, absent: 0, ungraded: 0, total: 0, counted: 0 })
    assert.strictEqual(r.overall.accuracy, 0)
    assert.strictEqual(r.overall.accuracyPercent, '0.0%')
    assert.deepStrictEqual(r.perQuestion, [])
    assert.deepStrictEqual(r.weakStudents, [])
  })

  atest('formatPercent 保留一位小数；formatTime 输出可读时间', () => {
    assert.strictEqual(reportMod.formatPercent(2 / 3), '66.7%')
    assert.strictEqual(reportMod.formatPercent(0), '0.0%')
    assert.strictEqual(reportMod.formatPercent(1), '100.0%')
    assert.strictEqual(reportMod.formatPercent(NaN), '—')
    assert.ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(reportMod.formatTime('2026-10-27T01:30:00.000Z')))
    assert.strictEqual(reportMod.formatTime('not-a-date'), 'not-a-date')
    assert.strictEqual(reportMod.formatTime(''), '')
  })

  atest('toTextReport 含班级/正确率/重讲题/薄弱学生/缺交', () => {
    const txt = reportMod.toTextReport(build())
    for (const k of ['本地测试班', '50.0%', '需重讲', '第2题', '张三', '缺交甲', '已判 2 人']) {
      assert.ok(txt.indexOf(k) > -1, '文本报告缺少「' + k + '」\n' + txt)
    }
  })

  atest('toCsv 表头 + 最难题目在前 + 中文标点不破坏列数', () => {
    const lines = reportMod.toCsv(build()).split('\n')
    assert.strictEqual(lines[0], '题号,正确人数,应答人数,错误率,处置,错误学生')
    assert.ok(lines[1].indexOf('2,1,3,66.7%,重讲') === 0, lines[1])
    assert.ok(lines[1].indexOf('张三 / 缺交甲') > -1, lines[1])
    assert.ok(lines[2].indexOf('1,2,3,33.3%,关注') === 0, lines[2])
    assert.strictEqual(lines.length, 3) // 表头 + 2 题
  })

  atest('toScoreCsv 含未提交（缺交）行且得分 0', () => {
    const lines = reportMod.toScoreCsv(build()).split('\n')
    assert.strictEqual(lines[0], '姓名,得分,满分,正确率,失分题')
    const zhang = lines.filter((l) => l.indexOf('张三') === 0)[0]
    assert.strictEqual(zhang, '张三,5,10,50.0%,2')
    const absent = lines.filter((l) => l.indexOf('缺交甲') === 0)[0]
    assert.strictEqual(absent, '缺交甲,0,10,0.0%,缺交')
  })

  for (const t of tests) {
    try {
      t.fn()
      passed++
      console.log('  ok  ' + t.name)
    } catch (err) {
      failed++
      failures.push({ name: t.name, err })
      console.log('  FAIL ' + t.name + ' :: ' + err.message)
    }
  }
}

runAsyncTests()
  .then(runGradingAsyncTests)
  .then(runGatingAsyncTests)
  .then(runProgressAsyncTests)
  .then(runReportTests)
  .then(() => {
    console.log('\n========================================')
    console.log('通过 ' + passed + ' / ' + (passed + failed) + (failed ? '，失败 ' + failed : '，全部通过'))
    if (failed) {
      for (const f of failures) console.log(' - ' + f.name + ': ' + f.err.message)
      process.exit(1)
    }
    process.exit(0)
  })
