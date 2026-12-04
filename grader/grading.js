/**
 * grader/grading.js — 判分引擎：把 GraderWorker 的 deps.gradeStudent 落地（P1-1 / M4）
 *
 * 单学生判分管线：取图（storage URL → dataURL）→ 组装 messages（system 提示词 + 图片 parts）
 *   → llm.chatStream 流式 → parseLlmJson → 返回结构化判分结果。
 * 输出校验不在此模块：由 worker 的 deps.validate（GraderValidate）完成，失败由 worker 重判。
 *
 * 纯逻辑部分（collectImagePaths/buildGradingMessages/studentPatchFromResult/
 * studentPatchFromError/toWorkerStudents）无 IO，可直接单测；
 * createGradeStudent/createGradingDeps 全部经依赖注入（adapters/fetchImageAsDataUrl/
 * prompt/validate/now），node 下用 mock 适配器可做集成测试。
 *
 * 浏览器挂 window.GraderGrading；node 走 module.exports。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.GraderGrading = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  /** 依赖解析：ctx 注入 → 浏览器全局 → node require（三档兜底） */
  function resolveMod(ctx, key, globalName, relPath) {
    if (ctx && ctx[key]) return ctx[key]
    if (typeof globalThis !== 'undefined' && globalThis[globalName]) return globalThis[globalName]
    if (typeof require === 'function') return require(relPath)
    throw new Error('缺少依赖模块: ' + globalName)
  }

  /**
   * 图片路径收集顺序：标准答案图（按 index 升序）→ 姓名图 → 作业图。
   * 与 grader/prompt.js 的图片说明（答案页/姓名页/作业页）严格一致，顺序错则 LLM 张冠李戴。
   */
  function collectImagePaths(task, student) {
    const paths = []
    const std = (task && task.standardAnswerImages ? task.standardAnswerImages : []).slice()
      .sort((a, b) => (Number(a && a.index) || 0) - (Number(b && b.index) || 0))
    for (const s of std) if (s && s.path) paths.push(s.path)
    if (student && student.name_image_path) paths.push(student.name_image_path)
    const hw = student && student.homework_image_paths ? student.homework_image_paths : []
    for (const p of hw) if (p) paths.push(p)
    return paths
  }

  /** messages[0] 必须为应用侧 system（平台要求）；user content = 1 text + N image parts */
  function buildGradingMessages(promptMod, images) {
    return [
      { role: 'system', content: promptMod.buildGradingSystemPrompt() },
      {
        role: 'user',
        content: [{ type: 'text', text: '请批改以下学生的作业，图片依次为：标准答案页、姓名页、作业页（可能多张）。' }]
          .concat(promptMod.imageParts(images)),
      },
    ]
  }

  /**
   * 校验模型是否真的看到了图片。
   * 无视觉能力的模型会「静默丢弃」image_url，仍按纯文字作答，返回
   * {"questions":[],"summary":"图片无法识别，请重新上传…"}；若只报「questions 为空」，
   * 使用者会以为全班判分失败却查不出原因。依据（2026-12-04 实测）：同端点
   * deepseek-v4-pro 带图仅 +16 prompt_tokens（图片被丢弃），deepseek-flash 带图 +1021（正常）。
   */
  function assertModelSawImages(result, model) {
    const qs = result && Array.isArray(result.questions) ? result.questions : null
    if (qs && qs.length) return
    const hint = String((result && result.summary) || '')
    if (/图片|图像|看不清|看不到|无法识别|重新上传|no image|image/i.test(hint)) {
      throw new Error(
        '模型未收到图片（该模型可能不支持多模态）：请改用支持视觉的模型（当前 "' + model + '"）。' +
        '模型原话：' + hint.slice(0, 60)
      )
    }
  }

  /** 相对路径或与本页同 origin → 同源（自部署 /api/files 需带会话 cookie）；否则跨域（云签名 URL，凭证省略） */
  function isSameOriginUrl(url) {
    if (typeof location === 'undefined') return false
    if (url.indexOf('://') === -1) return true
    return url.indexOf(location.origin) === 0
  }

  /** 默认取图实现（浏览器）：URL → fetch → blob → dataURL（V1 候选，P0 spike 定稿） */
  async function defaultFetchDataUrl(url) {
    const res = await fetch(url, isSameOriginUrl(url) ? { credentials: 'include' } : undefined)
    if (!res.ok) throw new Error('取图失败 (' + res.status + ')')
    const blob = await res.blob()
    return await new Promise(function (resolve, reject) {
      const fr = new FileReader()
      fr.onload = function () { resolve(fr.result) }
      fr.onerror = function () { reject(new Error('图片读取失败')) }
      fr.readAsDataURL(blob)
    })
  }

  /** 选模型：取首个未禁用模型；空列表即自部署未配 Key，明确报错 */
  async function pickModel(adapters) {
    if (!adapters || !adapters.llm || typeof adapters.llm.listModels !== 'function') return null
    const models = await adapters.llm.listModels()
    const list = (models || []).filter((m) => m && m.disabled !== true)
    if (!list.length) throw new Error('没有可用模型（自部署模式请配置 OPENAI_API_KEY）')
    return list[0].id
  }

  /**
   * 存储路径 → dataURL：先经 adapters.storage.imageUrl 解析
   * （云=签名 URL / 自部署=/api/files/…），无 storage 适配器（纯单测）时用路径本身。
   * fetchImpl 默认浏览器实现；判分与闸门共用，避免两处取图逻辑漂移。
   */
  async function imageToDataUrl(adapters, path, fetchImpl) {
    const fetchFn = fetchImpl || defaultFetchDataUrl
    const url = (adapters && adapters.storage && typeof adapters.storage.imageUrl === 'function')
      ? await adapters.storage.imageUrl(path)
      : path
    return await fetchFn(url)
  }

  /**
   * 生成 worker 的 deps.gradeStudent。
   * ctx = {adapters, task, expectedQuestions, expectedTotal, model, fetchImageAsDataUrl,
   *        prompt, validate, now, onStage, onDelta}
   * fetchImageAsDataUrl(url) 收到的是「存储路径经 adapters.storage.imageUrl 解析后的 URL」
   * （无 storage 适配器时为路径本身），需返回 dataURL。
   */
  function createGradeStudent(ctx) {
    ctx = ctx || {}
    const promptMod = resolveMod(ctx, 'prompt', 'GraderPrompt', './prompt.js')
    const validateMod = resolveMod(ctx, 'validate', 'GraderValidate', './validate.js')
    const fetchDataUrl = ctx.fetchImageAsDataUrl || defaultFetchDataUrl
    const now = ctx.now || function () { return new Date().toISOString() }
    let modelPromise = null // 池内复用：29 人只解析一次模型

    return async function gradeStudent(student) {
      const task = ctx.task || {}
      const paths = collectImagePaths(task, student)
      if (!paths.length) throw new Error('该学生没有可用图片')
      const images = []
      for (const p of paths) {
        if (ctx.onStage) ctx.onStage(student, 'fetch', p)
        images.push({ kind: 'dataurl', url: await imageToDataUrl(ctx.adapters, p, fetchDataUrl) })
      }
      if (ctx.onStage) ctx.onStage(student, 'llm')
      if (!modelPromise) {
        modelPromise = ctx.model ? Promise.resolve(ctx.model) : pickModel(ctx.adapters)
      }
      const model = await modelPromise
      const text = await ctx.adapters.llm.chatStream(
        { model, messages: buildGradingMessages(promptMod, images) },
        ctx.onDelta
      )
      // 先归一化再交给 worker 校验：总分以逐题求和为准（模型自加不可靠），
      // 满分以任务期望为准；避免模型算错总分就让整批判分失败。
      const parsed = validateMod.parseLlmJson(text)
      assertModelSawImages(parsed, model)
      return validateMod.normalizeResult(parsed, { expectedTotal: ctx.expectedTotal })
    }
  }

  /**
   * 判分结果 → students 表更新 patch（snake_case，字段集与 server/app.py allowed 一致）。
   * 姓名填充规则：教师录入的姓名始终优先；仅当原姓名为空时采纳识别名并记 name_confidence。
   * （姓名图是给 LLM 识别用的输入，不是覆盖源——本地测试曾暴露误覆盖问题）
   */
  function studentPatchFromResult(student, result, nowIso) {
    const patch = {
      grading_status: 'graded',
      score: Number.isFinite(result.score) ? result.score : null,
      total_score: Number.isFinite(result.totalScore) ? result.totalScore : null,
      summary: result.summary == null ? '' : String(result.summary),
      grading_result: result,
      graded_at: nowIso,
    }
    const recognized = result.name && String(result.name).trim() && String(result.name).trim() !== '(待识别)'
    const hasTeacherName = !!(student && student.name && String(student.name).trim())
    // 教师已录姓名 = 权威值：既不覆盖姓名，也不能被模型的 low 结论标成「姓名待确认」
    // （既有缺陷 D1：教师填了姓名，判分后仍出现「姓名待确认」徽标）。
    // 顺带治愈历史数据：此前被误标 low 的学生，重判后置信度回到 high。
    if (hasTeacherName) {
      patch.name_confidence = 'high'
    } else {
      if (recognized) {
        patch.name = String(result.name).trim()
      }
      if (result.nameConfidence === 'high' || result.nameConfidence === 'low') {
        patch.name_confidence = result.nameConfidence
      }
    }
    return patch
  }

  /** 失败学生 patch：只记错误摘要；grading_status 保持 pending，续判时自动重试 */
  function studentPatchFromError(err) {
    return { error_summary: (err && err.message) ? String(err.message) : String(err) }
  }

  /** DB 行（snake_case grading_status）→ worker 期望形状（gradingStatus） */
  function toWorkerStudents(students) {
    return (students || []).map(function (s) {
      return Object.assign({}, s, { gradingStatus: s.gradingStatus || s.grading_status || 'pending' })
    })
  }

  /** 组装 GraderWorker.gradeTask 的完整 deps（validate 口径 + 进度/落库回调透传） */
  function createGradingDeps(ctx) {
    ctx = ctx || {}
    const validateMod = resolveMod(ctx, 'validate', 'GraderValidate', './validate.js')
    return {
      gradeStudent: createGradeStudent(ctx),
      validate: function (result, student) {
        return validateMod.validateGradingResult(result, {
          expectedQuestions: ctx.expectedQuestions,
          expectedTotal: ctx.expectedTotal,
        })
      },
      concurrency: ctx.concurrency,
      maxRetries: ctx.maxRetries,
      baseDelayMs: ctx.baseDelayMs,
      sleep: ctx.sleep,
      onProgress: ctx.onProgress,
      onStudentDone: ctx.onStudentDone,
    }
  }

  return {
    collectImagePaths,
    buildGradingMessages,
    createGradeStudent,
    createGradingDeps,
    studentPatchFromResult,
    studentPatchFromError,
    toWorkerStudents,
    imageToDataUrl,
    defaultFetchDataUrl,
    pickModel,
  }
})
