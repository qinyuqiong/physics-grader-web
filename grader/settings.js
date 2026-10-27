/**
 * grader/settings.js — 设置校验、合并与掩码（P4-1，纯函数）
 *
 * 职责边界：
 *   - 前端（浏览器）用本模块做输入校验、部分合并与显示掩码；
 *   - 服务端另有同名掩码实现（server/app.py），两者规则必须一致——
 *     冒烟测试用固定 Key 断言两端口径相同，防止「前端显示 sk-a…uvwx、服务端返回另一串」。
 *
 * 关键安全约束：任何对外结构都不得包含明文 API Key（publicView 是唯一出口）。
 *
 * 浏览器挂 window.GraderSettings；node 走 module.exports。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.GraderSettings = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  const LIMITS = {
    baseMax: 200,
    modelMax: 100,
    keyMin: 8,
    keyMax: 200,
    concurrency: [1, 8],
    maxRetries: [0, 5],
    baseDelayMs: [100, 10000],
  }

  const DEFAULTS = {
    grading: { concurrency: 3, maxRetries: 3, baseDelayMs: 1000 },
  }

  function isInt(v) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v }

  /** API Key 掩码：够长露首尾各 4 位，否则全掩码；空值给占位文案 */
  function maskKey(key) {
    const s = key == null ? '' : String(key)
    if (!s) return '（未设置）'
    if (s.length < 12) return '••••••'
    return s.slice(0, 4) + '…' + s.slice(-4)
  }

  /**
   * 校验设置补丁（部分更新：未提供的字段不校验也不改）。
   * 返回 {ok, errors:[{field,msg}]}
   */
  function validateSettings(patch) {
    const errors = []
    const p = patch || {}
    const llm = p.llm || {}
    const gr = p.grading || {}

    if (llm.base !== undefined && llm.base !== null && String(llm.base).trim() !== '') {
      const b = String(llm.base).trim()
      if (!/^https?:\/\/[^\s]+$/.test(b)) {
        errors.push({ field: 'llm.base', msg: 'LLM 端点须是 http:// 或 https:// 开头的完整地址' })
      } else if (b.length > LIMITS.baseMax) {
        errors.push({ field: 'llm.base', msg: 'LLM 端点过长（上限 ' + LIMITS.baseMax + ' 字符）' })
      }
    }
    if (llm.model !== undefined && llm.model !== null && String(llm.model).trim() !== '') {
      const m = String(llm.model).trim()
      if (/\s/.test(m)) {
        errors.push({ field: 'llm.model', msg: '模型 ID 不能含空格' })
      } else if (m.length > LIMITS.modelMax) {
        errors.push({ field: 'llm.model', msg: '模型 ID 过长（上限 ' + LIMITS.modelMax + ' 字符）' })
      }
    }
    if (llm.apiKey !== undefined && llm.apiKey !== null && String(llm.apiKey) !== '') {
      const k = String(llm.apiKey)
      if (k.length < LIMITS.keyMin) {
        errors.push({ field: 'llm.apiKey', msg: 'API Key 长度不足（至少 ' + LIMITS.keyMin + ' 位）' })
      } else if (k.length > LIMITS.keyMax) {
        errors.push({ field: 'llm.apiKey', msg: 'API Key 过长' })
      }
    }
    if (gr.concurrency !== undefined && gr.concurrency !== null) {
      const v = Number(gr.concurrency)
      const [lo, hi] = LIMITS.concurrency
      if (!isInt(v) || v < lo || v > hi) {
        errors.push({ field: 'grading.concurrency', msg: '判分并发须为 ' + lo + '~' + hi + ' 的整数' })
      }
    }
    if (gr.maxRetries !== undefined && gr.maxRetries !== null) {
      const v = Number(gr.maxRetries)
      const [lo, hi] = LIMITS.maxRetries
      if (!isInt(v) || v < lo || v > hi) {
        errors.push({ field: 'grading.maxRetries', msg: '重试次数须为 ' + lo + '~' + hi + ' 的整数' })
      }
    }
    if (gr.baseDelayMs !== undefined && gr.baseDelayMs !== null) {
      const v = Number(gr.baseDelayMs)
      const [lo, hi] = LIMITS.baseDelayMs
      if (!isInt(v) || v < lo || v > hi) {
        errors.push({ field: 'grading.baseDelayMs', msg: '退避基数须为 ' + lo + '~' + hi + ' 毫秒的整数' })
      }
    }
    return { ok: errors.length === 0, errors }
  }

  /**
   * 部分合并：仅改动提供的字段。
   *   - llm.apiKey 为空串 → 视为「不修改」（前端不回显明文，留空即不改）
   *   - llm.clearApiKey === true → 清除 Key
   * 返回 {next, changed:[字段路径]}
   */
  function mergeSettings(current, patch) {
    const cur = current || {}
    const p = patch || {}
    const next = {
      llm: Object.assign({}, cur.llm || {}),
      grading: Object.assign({}, DEFAULTS.grading, cur.grading || {}),
    }
    const changed = []

    const pl = p.llm || {}
    if (pl.base !== undefined && pl.base !== null && String(pl.base).trim() !== '' &&
        String(pl.base).trim() !== String(cur.llm && cur.llm.base)) {
      next.llm.base = String(pl.base).trim()
      changed.push('llm.base')
    }
    if (pl.model !== undefined && pl.model !== null && String(pl.model).trim() !== '' &&
        String(pl.model).trim() !== String(cur.llm && cur.llm.model)) {
      next.llm.model = String(pl.model).trim()
      changed.push('llm.model')
    }
    if (pl.clearApiKey === true) {
      if (String(cur.llm && cur.llm.apiKey) !== '') {
        next.llm.apiKey = ''
        changed.push('llm.apiKey')
      }
    } else if (pl.apiKey !== undefined && pl.apiKey !== null && String(pl.apiKey) !== '') {
      if (String(pl.apiKey) !== String(cur.llm && cur.llm.apiKey)) {
        next.llm.apiKey = String(pl.apiKey)
        changed.push('llm.apiKey')
      }
    }
    // Key 掩码落盘（不存明文）
    if (changed.indexOf('llm.apiKey') > -1) next.llm.apiKeyMasked = maskKey(next.llm.apiKey)

    const pg = p.grading || {}
    for (const k of ['concurrency', 'maxRetries', 'baseDelayMs']) {
      if (pg[k] === undefined || pg[k] === null || pg[k] === '') continue
      const v = Number(pg[k])
      if (!isFinite(v)) continue
      if (v !== next.grading[k]) {
        next.grading[k] = v
        changed.push('grading.' + k)
      }
    }
    return { next, changed }
  }

  /** 把设置里的判分参数写回配置对象（不可变：返回新对象） */
  function applyGradingConfig(config, grading) {
    const c = config || {}
    const g = grading || {}
    const next = Object.assign({}, c)
    next.grading = Object.assign({}, c.grading || {})
    for (const k of ['concurrency', 'maxRetries', 'baseDelayMs']) {
      if (g[k] === undefined || g[k] === null || g[k] === '') continue
      const v = Number(g[k])
      if (isFinite(v)) next.grading[k] = v
    }
    return next
  }

  /** 来源判定：settings（设置文件）优先，其次 env（环境变量），再次 default */
  function describeSources(settings, env) {
    const s = (settings && settings.llm) || {}
    const e = (env && env.llm) || {}
    const pick = function (k) {
      if (s[k]) return 'settings'
      if (e[k]) return 'env'
      return 'default'
    }
    return { llm: { base: pick('base'), model: pick('model'), apiKey: pick('apiKey') } }
  }

  /** 对外视图：只给掩码，绝不给明文 Key */
  function publicView(settings, sources) {
    const s = (settings || {}).llm || {}
    const g = (settings || {}).grading || DEFAULTS.grading
    return {
      llm: {
        base: s.base || '',
        model: s.model || '',
        apiKeySet: !!s.apiKey,
        apiKeyMasked: maskKey(s.apiKey),
      },
      grading: {
        concurrency: Number(g.concurrency) || DEFAULTS.grading.concurrency,
        maxRetries: Number(g.maxRetries) || DEFAULTS.grading.maxRetries,
        baseDelayMs: Number(g.baseDelayMs) || DEFAULTS.grading.baseDelayMs,
      },
      sources: sources || { llm: { base: 'default', model: 'default', apiKey: 'default' } },
    }
  }

  return {
    maskKey, validateSettings, mergeSettings, applyGradingConfig, describeSources, publicView,
    LIMITS, DEFAULTS,
  }
})
