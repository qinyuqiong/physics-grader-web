/**
 * grader/gating.js — M3 答案匹配闸门（判分前置校验）
 *
 * 抽查「前/中/后」3 名学生的试卷首页，与标准答案比对：题型数量、逐题抽样、物理事实反查。
 * 全部一致 → ready；任一不符 / 校验异常 → matching_failed（fail-closed），带证据与原因。
 *
 * 纯逻辑（collectStdPaths/pickSamples/buildGateMessages/parseGateResult/aggregateGate/gateStatus）
 * 无 IO 可直接单测；createGateRunner/runGate 经依赖注入（adapters/fetchImageAsDataUrl/model/now）可集成测试。
 *
 * 浏览器挂 window.GraderGating；node 走 module.exports。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.GraderGating = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  /** 依赖解析：ctx 注入 → 浏览器全局 → node require（三档兜底） */
  function resolveMod(ctx, key, globalName, relPath) {
    if (ctx && ctx[key]) return ctx[key]
    if (typeof globalThis !== 'undefined' && globalThis[globalName]) return globalThis[globalName]
    if (typeof require === 'function') return require(relPath)
    throw new Error('缺少依赖模块: ' + globalName)
  }

  /** 标准答案图路径（按 index 升序，跳过空路径） */
  function collectStdPaths(task) {
    return (task && task.standardAnswerImages ? task.standardAnswerImages : [])
      .slice()
      .sort(function (a, b) { return (Number(a && a.index) || 0) - (Number(b && b.index) || 0) })
      .map(function (s) { return s && s.path })
      .filter(Boolean)
  }

  /** 前/中/后均匀抽样：按位置等距取 n 个，去重，最多 n 人 */
  function pickSamples(students, n) {
    const list = (students || []).slice()
    if (!list.length) return []
    const limit = Math.max(1, Math.min(Number(n) || 3, list.length))
    const idxs = []
    if (limit === 1) idxs.push(0)
    else {
      for (let k = 0; k < limit; k++) {
        idxs.push(Math.round(k * (list.length - 1) / (limit - 1)))
      }
    }
    const out = []
    const seen = {}
    idxs.forEach(function (i) {
      if (!seen[i]) { seen[i] = 1; out.push(list[i]) }
    })
    return out
  }

  /** 闸门 messages：system 校验员提示词 + 答案图 + 单生试卷图 */
  function buildGateMessages(promptMod, images) {
    return [
      { role: 'system', content: promptMod.buildGateSystemPrompt() },
      {
        role: 'user',
        content: [{ type: 'text', text: '请校验以下标准答案与学生试卷是否为同一份试卷。' }]
          .concat(promptMod.imageParts(images)),
      },
    ]
  }

  /** 解析并校验闸门输出：match 必须为布尔，evidence 缺省为空数组 */
  function parseGateResult(text, parseLlmJson) {
    const obj = parseLlmJson(text)
    if (!obj || typeof obj !== 'object') throw new Error('闸门结果不是对象')
    if (typeof obj.match !== 'boolean') throw new Error('闸门结果缺少 match 布尔字段')
    return {
      match: obj.match,
      evidence: Array.isArray(obj.evidence) ? obj.evidence : [],
      reason: obj.reason == null ? '' : String(obj.reason),
    }
  }

  /** 聚合多生校验：全部 true 才算通过（空结果 fail-closed） */
  function aggregateGate(checks) {
    const list = (checks || []).filter(Boolean)
    const failed = list.filter(function (c) { return !c.match })
    return {
      match: list.length > 0 && failed.length === 0,
      checked: list.length,
      failed: failed.map(function (c) {
        return {
          idx: c.idx,
          name: c.name || '',
          reason: c.reason || '',
          evidence: Array.isArray(c.evidence) ? c.evidence : [],
        }
      }),
      reason: failed.map(function (c) { return c.reason }).filter(Boolean).join('；'),
    }
  }

  /** 任务状态映射：通过 → ready；否则 matching_failed */
  function gateStatus(agg) {
    return agg && agg.match ? 'ready' : 'matching_failed'
  }

  /**
   * 生成单生校验函数。
   * ctx = {adapters, task, model, fetchImageAsDataUrl, prompt, validate, grading, onDelta, now}
   */
  function createGateRunner(ctx) {
    ctx = ctx || {}
    const promptMod = resolveMod(ctx, 'prompt', 'GraderPrompt', './prompt.js')
    const validateMod = resolveMod(ctx, 'validate', 'GraderValidate', './validate.js')
    const gradingMod = resolveMod(ctx, 'grading', 'GraderGrading', './grading.js')
    const fetchDataUrl = ctx.fetchImageAsDataUrl || gradingMod.defaultFetchDataUrl
    let modelPromise = null

    return async function checkStudent(student) {
      const task = ctx.task || {}
      const stdPaths = collectStdPaths(task)
      const hw = (student.homework_image_paths || [])[0] // 只取首页，控制 token 与耗时
      if (!hw) throw new Error('该学生没有作业图，无法校验')
      const images = []
      for (const p of stdPaths) {
        images.push({ kind: 'dataurl', url: await gradingMod.imageToDataUrl(ctx.adapters, p, fetchDataUrl) })
      }
      images.push({ kind: 'dataurl', url: await gradingMod.imageToDataUrl(ctx.adapters, hw, fetchDataUrl) })

      if (!modelPromise) {
        modelPromise = ctx.model ? Promise.resolve(ctx.model) : gradingMod.pickModel(ctx.adapters)
      }
      const model = await modelPromise
      const text = await ctx.adapters.llm.chatStream(
        { model: model, messages: buildGateMessages(promptMod, images) },
        ctx.onDelta
      )
      const r = parseGateResult(text, validateMod.parseLlmJson)
      r.idx = student.idx
      r.name = student.name || ''
      return r
    }
  }

  /**
   * 跑闸门：抽样 → 并行校验 → 聚合。单生失败（取图/LLM）按不符处理并保留原因（fail-closed），
   * 但「缺答案图 / 无学生 / 无模型」属配置问题，直接抛错。
   * @returns {match, checked, failed[], reason, at}
   */
  async function runGate(ctx) {
    ctx = ctx || {}
    if (!collectStdPaths(ctx.task).length) throw new Error('缺少标准答案图，无法校验')
    const students = ctx.students || []
    if (!students.length) throw new Error('没有可校验的学生，无法校验')
    // 模型先行解析：配置类错误（未配 Key）必须直接抛出，
    // 否则会被下面的 fail-closed 吞成「试卷不符」，误导教师
    const gradingMod = resolveMod(ctx, 'grading', 'GraderGrading', './grading.js')
    const model = ctx.model || await gradingMod.pickModel(ctx.adapters)
    const samples = pickSamples(students, ctx.sampleSize || 3)
    const check = createGateRunner(Object.assign({}, ctx, { model: model }))
    const results = await Promise.all(samples.map(function (s) {
      return Promise.resolve()
        .then(function () { return check(s) })
        .catch(function (e) {
          return {
            idx: s.idx,
            name: s.name || '',
            match: false,
            evidence: [],
            reason: (e && e.message) ? String(e.message) : '校验失败',
          }
        })
    }))
    const agg = aggregateGate(results)
    agg.at = (ctx.now || function () { return new Date().toISOString() })()
    return agg
  }

  return {
    collectStdPaths,
    pickSamples,
    buildGateMessages,
    parseGateResult,
    aggregateGate,
    gateStatus,
    createGateRunner,
    runGate,
  }
})
