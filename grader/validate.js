/**
 * grader/validate.js — 判分输出校验与 LLM JSON 解析（纯函数）
 * 校验失败 → worker 自动重判一次，仍失败进人工复核列表（设计文档 M4）。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.GraderValidate = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  /**
   * @param result LLM 返回的结构化判分结果
   * @param opts {expectedQuestions: number[], expectedTotal: number}
   * @returns {ok, errors[], warnings[]}
   */
  function validateGradingResult(result, opts) {
    opts = opts || {}
    const errors = []
    const warnings = []
    if (!result || typeof result !== 'object') {
      return { ok: false, errors: ['结果不是对象'], warnings }
    }
    const qs = Array.isArray(result.questions) ? result.questions : []
    if (!qs.length) errors.push('questions 为空')

    if (!result.name || !String(result.name).trim()) {
      warnings.push('姓名为空，需人工确认')
    }
    if (result.nameConfidence && ['high', 'low'].indexOf(result.nameConfidence) === -1) {
      errors.push('nameConfidence 非法: ' + result.nameConfidence)
    }

    const seen = new Set()
    for (const q of qs) {
      if (q.q == null) { errors.push('存在缺 q 字段的题目'); continue }
      if (seen.has(q.q)) errors.push('题号重复: ' + q.q)
      seen.add(q.q)
    }

    if (Array.isArray(opts.expectedQuestions) && opts.expectedQuestions.length) {
      const missing = opts.expectedQuestions.filter((q) => !seen.has(q))
      if (missing.length) errors.push('缺少题目: ' + missing.join(','))
      const extra = Array.from(seen).filter((q) => opts.expectedQuestions.indexOf(q) === -1)
      if (extra.length) errors.push('多出题目: ' + extra.join(','))
    }

    const sum = qs.reduce((a, q) => {
      const s = Number.isFinite(q.score) ? q.score : (q.correct ? 1 : 0)
      return a + s
    }, 0)
    if (Number.isFinite(result.score) && Math.abs(result.score - sum) > 1e-9) {
      errors.push('score(' + result.score + ') 与逐题得分和(' + sum + ') 不一致')
    }
    if (opts.expectedTotal != null && Number.isFinite(result.totalScore) &&
        result.totalScore !== opts.expectedTotal) {
      errors.push('totalScore(' + result.totalScore + ') 与期望(' + opts.expectedTotal + ') 不符')
    }
    return { ok: errors.length === 0, errors, warnings }
  }

  /**
   * 归一化模型输出，消除「模型算术错误」导致的整批判分失败。
   * 依据（2026-12-04 实测）：关闭推理时同一端点 8/10 名学生自加总分与逐题得分和不符
   * （score(56) vs 逐题和(58)），若直接判为校验失败会让整批任务挂掉；
   * 而逐题得分才是判分依据，故由代码纠正总分与满分，并保留模型原值供审计。
   * @param result 已解析的判分对象（就地修改并返回）
   * @param opts {expectedTotal: number}
   */
  function normalizeResult(result, opts) {
    opts = opts || {}
    if (!result || typeof result !== 'object') return result
    const qs = Array.isArray(result.questions) ? result.questions : []
    if (qs.length) {
      const sum = Math.round(qs.reduce((a, q) => {
        const s = Number.isFinite(q.score) ? q.score : (q.correct ? 1 : 0)
        return a + s
      }, 0) * 100) / 100
      if (!Number.isFinite(result.score) || Math.abs(result.score - sum) > 1e-9) {
        result.modelScore = Number.isFinite(result.score) ? result.score : null
        result.score = sum
      }
    }
    if (opts.expectedTotal != null && result.totalScore !== opts.expectedTotal) {
      result.modelTotalScore = result.totalScore == null ? null : result.totalScore
      result.totalScore = opts.expectedTotal
    }
    return result
  }

  /** 从 start 起按大括号配平扫描（尊重字符串与转义），返回首个完整对象文本；未闭合返回 null */
  function sliceBalancedObject(t, start) {
    let depth = 0
    let inStr = false
    let esc = false
    for (let i = start; i < t.length; i++) {
      const ch = t[i]
      if (inStr) {
        if (esc) esc = false
        else if (ch === '\\') esc = true
        else if (ch === '"') inStr = false
        continue
      }
      if (ch === '"') { inStr = true; continue }
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) return t.slice(start, i + 1)
      }
    }
    return null
  }

  /** 从 LLM 文本中解析 JSON 对象：剥 markdown 围栏、容忍前后杂音 */
  function parseLlmJson(text) {
    let t = String(text == null ? '' : text).trim()
    t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
    const start = t.indexOf('{')
    if (start === -1) throw new Error('未找到 JSON 对象')
    // 按括号配平取「首个完整对象」：若用 first-{-to-last-} 切片，
    // JSON 之后的说明文字里出现 '}' 会把尾巴带进来，JSON.parse 直接报
    // "Unexpected non-whitespace character after JSON"（实测出现过）。
    const objText = sliceBalancedObject(t, start)
    if (!objText) throw new Error('JSON 对象不完整（大括号未闭合）')
    return JSON.parse(objText)
  }

  return { validateGradingResult, parseLlmJson, normalizeResult }
})
