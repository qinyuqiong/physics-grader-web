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

  /** 从 LLM 文本中解析 JSON 对象：剥 markdown 围栏、容忍前后杂音 */
  function parseLlmJson(text) {
    let t = String(text == null ? '' : text).trim()
    t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
    const start = t.indexOf('{')
    const end = t.lastIndexOf('}')
    if (start === -1 || end === -1 || end < start) throw new Error('未找到 JSON 对象')
    return JSON.parse(t.slice(start, end + 1))
  }

  return { validateGradingResult, parseLlmJson }
})
