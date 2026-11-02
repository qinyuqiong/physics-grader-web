/**
 * ui/clipboard.js — 复制文本到剪贴板（P7-1）
 *
 * 为什么要抽出来：复制逻辑原本在 report / settings / lan 三处各写一遍，
 * 且三处都只在「clipboard API 不存在」时降级——**API 存在但被拒绝时没有降级**。
 * 实测（headless Chromium）：writeText 抛 `Write permission denied`，用户点「复制」只会看到失败。
 *
 * 现在的策略：先试 async clipboard，失败（不带条件）退回 execCommand，两者都失败才报错。
 * 依赖注入 env 便于在 node 里单测，不碰真实浏览器。
 */

(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.GraderClipboard = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
function copyText(text, env) {
  const e = env || (typeof window !== 'undefined' ? window : {})
  const doc = e.document
  const value = String(text == null ? '' : text)

  function legacy() {
    return new Promise(function (resolve, reject) {
      if (!doc || typeof doc.createElement !== 'function' || typeof doc.execCommand !== 'function') {
        reject(new Error('浏览器不支持剪贴板写入'))
        return
      }
      const ta = doc.createElement('textarea')
      ta.value = value
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
      ta.style.top = '-1000px'
      ta.style.opacity = '0'
      let ok = false
      try {
        doc.body.appendChild(ta)
        ta.select()
        ok = doc.execCommand('copy')
      } catch (err) {
        reject(err)
        return
      } finally {
        try { doc.body.removeChild(ta) } catch (err) { /* 已移除 */ }
      }
      if (ok) resolve()
      else reject(new Error('浏览器不允许剪贴板写入'))
    })
  }

  const clip = e.navigator && e.navigator.clipboard
  if (clip && typeof clip.writeText === 'function') {
    return Promise.resolve(clip.writeText(value)).catch(function () {
      // 被拒（权限/无焦点/非安全上下文）→ 无条件走降级，不把失败直接抛给用户
      return legacy()
    })
  }
  return legacy()
}

return { copyText: copyText }
})
