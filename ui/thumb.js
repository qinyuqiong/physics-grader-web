/**
 * ui/thumb.js — 上传向导缩略图辅助（纯函数）
 *
 * - rotScale(rot, boxW, boxH)：旋转后仍「覆盖」缩略图盒子的缩放系数。
 *   90/270° 时视觉宽高互换，需放大 max(w/h, h/w) 才能继续盖满 110×82 盒子；
 *   0/180° 不缩放。
 * - thumbImgHtml(item, boxW, boxH)：带旋转 transform 的 <img>，删除/旋转后 UI 实时反馈
 *   （回归：旋转曾只改按钮文案，缩略图不转，教师无法判断旋转状态）。
 *
 * 浏览器挂 window.UiThumb；node 走 module.exports。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.UiThumb = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  /** 归一化到 [0, 360)；非数字按 0 */
  function normRot(rot) {
    const r = Number(rot)
    if (!isFinite(r)) return 0
    return ((r % 360) + 360) % 360
  }

  function rotScale(rot, boxW, boxH) {
    const r = normRot(rot)
    if (r !== 90 && r !== 270) return 1
    const w = Number(boxW) || 1, h = Number(boxH) || 1
    return Math.max(w / h, h / w)
  }

  function escapeAttr(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }

  /** <img> HTML：rot=0 且无需缩放时不带 style；否则 transform:rotate(rot) scale(k) */
  function thumbImgHtml(item, boxW, boxH) {
    const rot = normRot(item && item.rot)
    const scale = rotScale(rot, boxW, boxH)
    const style = (rot === 0 && scale === 1)
      ? ''
      : 'transform:rotate(' + rot + 'deg) scale(' + scale.toFixed(3) + ')'
    return '<img src="' + escapeAttr(item && item.url) + '" alt=""' +
      (style ? ' style="' + style + '"' : '') + '>'
  }

  return { normRot, rotScale, thumbImgHtml, escapeAttr }
})
