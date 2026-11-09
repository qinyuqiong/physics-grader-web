/**
 * ui/lightbox.js — 图片放大查看（灯箱）
 *
 * 为什么单独抽模块：复核卡、学生答卷、标准答案图三处的缩略图都要能点开看原图，
 * 且同一个学生的多张图要能左右切换；各自写一遍弹窗会立刻出现三份键盘/关闭逻辑。
 *
 * DOM 约定（由渲染方写入，灯箱只读，不依赖任何适配器）：
 *   data-zoom="1"                 可点击放大
 *   data-zoom-group="stu-1"       同一组可左右切换（缺省时单独成组）
 *   data-zoom-caption="..."       大图下方说明
 *   data-zoom-src="..."           最终图片地址；图片是异步懒加载的，
 *                                 由 hydrateImages() 在拿到地址后补齐，优先级最高
 *
 * 纯函数 collectGroup() 不碰 DOM，可在 node 里单测（元素是 DOM-like 对象即可）。
 * 浏览器挂 window.UiLightbox；node 走 module.exports。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.UiLightbox = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  const ZOOM_SEL = '[data-zoom]'
  const GROUP_ATTR = 'data-zoom-group'

  function attr(el, name) {
    return el && typeof el.getAttribute === 'function' ? (el.getAttribute(name) || '') : ''
  }

  function zoomSrc(el) {
    if (!el) return ''
    return attr(el, 'data-zoom-src') || el.currentSrc || el.src || attr(el, 'src') || ''
  }

  function captionOf(el, i, total) {
    return attr(el, 'data-zoom-caption') || (total > 1 ? '图片 ' + (i + 1) + ' / ' + total : '图片查看')
  }

  /**
   * 把一组可放大元素转成灯箱数据。
   * 尚未加载出地址的元素会被跳过（index 仍按过滤后的位置算），避免点开一张空白图。
   * @param {ArrayLike} elements DOM-like 元素集合
   * @param {Object} activeEl 被点击的元素
   * @returns {{items: Array<{src:string,caption:string}>, index:number}}
   */
  function collectGroup(elements, activeEl) {
    const list = Array.prototype.slice.call(elements || [])
    const items = []
    let index = 0
    let seenActive = false
    list.forEach(function (el, i) {
      const src = zoomSrc(el)
      if (!src) return
      if (el === activeEl) { index = items.length; seenActive = true }
      items.push({ src: src, caption: captionOf(el, i, list.length) })
    })
    return { items: items, index: seenActive ? index : 0 }
  }

  let dom = null
  let state = { items: [], index: 0 }
  let bound = false
  let prevOverflow = ''

  function doc() {
    return typeof document !== 'undefined' ? document
      : (typeof window !== 'undefined' && window.document) || null
  }

  function ensureDom() {
    if (dom) return dom
    const d = doc()
    if (!d || !d.body) return null
    const el = d.createElement('div')
    el.id = 'lb'
    el.className = 'lb hidden'
    el.setAttribute('role', 'dialog')
    el.setAttribute('aria-modal', 'true')
    el.setAttribute('aria-label', '图片放大查看')
    el.innerHTML =
      '<div class="lb-top"><span class="lb-title">图片放大查看</span>' +
      '<button type="button" class="lb-x" aria-label="关闭">×</button></div>' +
      '<div class="lb-stage">' +
      '<button type="button" class="lb-nav lb-prev" aria-label="上一张">‹</button>' +
      '<img class="lb-img" alt="">' +
      '<button type="button" class="lb-nav lb-next" aria-label="下一张">›</button>' +
      '</div>' +
      '<div class="lb-bar"><span class="lb-caption"></span><span class="lb-count"></span></div>'
    d.body.appendChild(el)
    const stage = el.querySelector('.lb-stage')
    dom = {
      root: el,
      img: el.querySelector('.lb-img'),
      caption: el.querySelector('.lb-caption'),
      count: el.querySelector('.lb-count'),
      prev: el.querySelector('.lb-prev'),
      next: el.querySelector('.lb-next'),
      closeBtn: el.querySelector('.lb-x'),
    }
    dom.closeBtn.onclick = close
    dom.prev.onclick = function () { step(-1) }
    dom.next.onclick = function () { step(1) }
    el.addEventListener('click', function (e) {
      if (e.target === el || e.target === stage) close()
    })
    return dom
  }

  function paint() {
    if (!dom || !state.items.length) return
    const it = state.items[state.index] || {}
    dom.img.src = it.src || ''
    dom.img.alt = it.caption || ''
    dom.caption.textContent = it.caption || ''
    dom.count.textContent = (state.index + 1) + ' / ' + state.items.length
    const multi = state.items.length > 1
    dom.prev.classList.toggle('hidden', !multi)
    dom.next.classList.toggle('hidden', !multi)
  }

  function open(items, index) {
    if (!items || !items.length) return
    const box = ensureDom()
    if (!box) return
    state.items = items.slice()
    state.index = Math.max(0, Math.min(index || 0, state.items.length - 1))
    box.root.classList.remove('hidden')
    const d = doc()
    if (d && d.body) { prevOverflow = d.body.style.overflow; d.body.style.overflow = 'hidden' }
    paint()
    if (box.closeBtn.focus) box.closeBtn.focus()
  }

  function close() {
    if (!dom) return
    dom.root.classList.add('hidden')
    dom.img.removeAttribute('src')
    const d = doc()
    if (d && d.body) d.body.style.overflow = prevOverflow
    state = { items: [], index: 0 }
  }

  function step(delta) {
    if (!state.items.length) return
    state.index = (state.index + delta + state.items.length) % state.items.length
    paint()
  }

  function isOpen() {
    return !!(dom && !dom.root.classList.contains('hidden'))
  }

  /** 文档级事件委托：缩略图是异步渲染的，委托比逐张绑定可靠 */
  function bind() {
    if (bound) return false
    const d = doc()
    if (!d) return false
    bound = true
    d.addEventListener('click', function (e) {
      const t = e.target
      const el = t && t.closest ? t.closest(ZOOM_SEL) : null
      if (!el) return
      // 该图还没拿到地址：宁可这次不响应，也不能打开同组的另一张（点 A 弹 B）
      if (!zoomSrc(el)) return
      const group = attr(el, GROUP_ATTR)
      const all = Array.prototype.slice.call(d.querySelectorAll(ZOOM_SEL)).filter(function (x) {
        return attr(x, GROUP_ATTR) === group
      })
      const picked = collectGroup(all.length ? all : [el], el)
      if (!picked.items.length) return
      e.preventDefault()
      open(picked.items, picked.index)
    })
    d.addEventListener('keydown', function (e) {
      if (!isOpen()) return
      if (e.key === 'Escape') close()
      else if (e.key === 'ArrowLeft') step(-1)
      else if (e.key === 'ArrowRight') step(1)
    })
    return true
  }

  return { collectGroup, zoomSrc, open, close, step, isOpen, bind }
})
