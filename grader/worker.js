/**
 * grader/worker.js — 判分 worker：并发池 + 重试退避 + 断点续判（浏览器端运行）
 *
 * - createPool(concurrency)：通用并发池，失败隔离、指数退避、quota_rate_limited 按 retryAfterMs。
 * - gradeTask(task, deps)：逐学生判分编排；跳过已 graded（断点续判）；校验失败重判；
 *   每生完成即经 onStudentDone 落库（在并发池内完成即写，刷新中断后重入才能跳过——顺序不保证）。
 *
 * deps = { gradeStudent, validate, sleep, onProgress, onStudentDone, concurrency, maxRetries, baseDelayMs }
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.GraderWorker = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  function createPool(concurrency) {
    const limit = Math.max(1, Number(concurrency) || 1)
    return {
      /**
       * @param items 任务项数组
       * @param workerFn async (item, attempt) => value；抛错即失败
       * @param opts {maxRetries=3, baseDelayMs=1000, sleep, onProgress}
       * @returns {results:[{item, ok, value|error}], done, failed, total}
       */
      async run(items, workerFn, opts) {
        opts = opts || {}
        const maxRetries = opts.maxRetries == null ? 3 : opts.maxRetries
        const baseDelayMs = opts.baseDelayMs == null ? 1000 : opts.baseDelayMs
        const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)))
        const results = []
        let cursor = 0
        let done = 0
        let failed = 0

        async function lane() {
          while (true) {
            const i = cursor++
            if (i >= items.length) return
            const item = items[i]
            let ok = false
            let value = null
            let lastErr = null
            for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
              try {
                value = await workerFn(item, attempt)
                ok = true
                break
              } catch (err) {
                lastErr = err
                if (attempt <= maxRetries) {
                  const wait = (err && Number.isFinite(err.retryAfterMs))
                    ? err.retryAfterMs
                    : baseDelayMs * Math.pow(2, attempt - 1)
                  await sleep(wait)
                }
              }
            }
            if (ok) {
              done++
              results.push({ item, ok: true, value })
            } else {
              failed++
              results.push({ item, ok: false, error: lastErr })
            }
            if (opts.onProgress) {
              opts.onProgress({ done, failed, total: items.length, last: item })
            }
          }
        }

        const lanes = []
        for (let i = 0; i < Math.min(limit, items.length); i++) lanes.push(lane())
        await Promise.all(lanes)
        return { results, done, failed, total: items.length }
      },
    }
  }

  /**
   * 逐学生判分编排。
   * @param task {taskId, students:[{idx, name, gradingStatus, ...}]}
   * @param deps 见文件头
   * @returns {total, skipped, done, failed, results}
   */
  async function gradeTask(task, deps) {
    deps = deps || {}
    const students = task.students || []
    const pending = students.filter((s) => s.gradingStatus !== 'graded')
    const skipped = students.length - pending.length
    const doneIdx = []

    const pool = createPool(deps.concurrency || 3)
    const out = await pool.run(pending, async (s) => {
      const result = await deps.gradeStudent(s)
      const v = deps.validate ? deps.validate(result, s) : { ok: true, errors: [], warnings: [] }
      if (!v.ok) {
        const e = new Error('校验失败: ' + (v.errors || []).join('; '))
        e.validation = true
        throw e
      }
      // 每生完成即落库（断点续判依赖此语义）：落库失败不否定判分结果，只记日志
      if (deps.onStudentDone) {
        try {
          await deps.onStudentDone(s, result)
        } catch (e) {
          console.error('[worker] 学生落库失败', s && s.idx, e)
        }
      }
      return { student: s, result }
    }, {
      maxRetries: deps.maxRetries == null ? 3 : deps.maxRetries,
      baseDelayMs: deps.baseDelayMs == null ? 1000 : deps.baseDelayMs,
      sleep: deps.sleep,
      onProgress: (p) => {
        if (deps.onProgress) {
          // last 透传：UI 进度标签可显示「正在判：某学生」
          deps.onProgress({ done: p.done, failed: p.failed, total: students.length, last: p.last })
        }
      },
    })

    for (const r of out.results) {
      if (r.ok) doneIdx.push(r.value.student.idx)
    }
    return { total: students.length, skipped, done: out.done, failed: out.failed, results: out.results, doneIdx }
  }

  return { createPool, gradeTask }
})
