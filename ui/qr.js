/**
 * ui/qr.js — 把文本画成二维码 SVG（P7-1）
 *
 * 为什么自己封装而不直接用库的 DOM 绘制：
 *   1. 库的绘制需要挂在页面元素上，无法在 node 里单测；
 *      这里只产出字符串，输入→输出确定，可以离线断言。
 *   2. 我们需要"白底黑块"的固定观感：深色主题下反色二维码扫不出来。
 *
 * 依赖 ui/qrcode-generator.js（MIT，Kazuhiko Arase），随包分发、不走 CDN——
 * 部署现场常是校园网或离线机，引 CDN 会直接白屏。
 */
(function (root, factory) {
  const api = factory(root)
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.GraderQr = api
})(typeof self !== 'undefined' ? self : globalThis, function (root) {
  let lib = null

  function getLib() {
    if (lib) return lib
    if (root && typeof root.qrcode === 'function') {
      lib = root.qrcode
      return lib
    }
    if (typeof require === 'function') {
      try {
        lib = require('./qrcode-generator.js')
        return lib
      } catch (e) {
        lib = null
      }
    }
    return null
  }

  function make(text, level) {
    const qrcode = getLib()
    if (!qrcode) throw new Error('二维码库未加载（ui/qrcode-generator.js）')
    if (text == null || String(text) === '') throw new Error('二维码内容为空')
    const qr = qrcode(0, level || 'M')   // 版本 0 = 按内容自动选
    qr.addData(String(text))
    qr.make()
    return qr
  }

  /** 模块数（含内容区，不含静区）。便于测试与估算尺寸 */
  function moduleCount(text, level) {
    return make(text, level).getModuleCount()
  }

  /**
   * 生成 SVG 字符串。
   * @param {string} text 要编码的内容（URL）
   * @param {{size?:number, quiet?:number, level?:string, dark?:string, light?:string}} opts
   * @returns {string}
   */
  function toSvg(text, opts) {
    const o = opts || {}
    const quiet = o.quiet == null ? 4 : Math.max(0, o.quiet)   // 静区：扫码必需，默认 4 模块
    const dark = o.dark || '#000000'
    const light = o.light || '#ffffff'
    const qr = make(text, o.level)
    const count = qr.getModuleCount()
    const total = count + quiet * 2

    let d = ''
    for (let r = 0; r < count; r += 1) {
      for (let c = 0; c < count; c += 1) {
        if (!qr.isDark(r, c)) continue
        // 每个模块画成 1×1 的方块；viewBox 单位为模块，缩放交给外层尺寸
        d += 'M' + (c + quiet) + ' ' + (r + quiet) + 'h1v1h-1z'
      }
    }

    const size = o.size || 200
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + ' ' + total +
      '" width="' + size + '" height="' + size + '" shape-rendering="crispEdges" role="img" aria-label="扫码打开">' +
      '<rect width="' + total + '" height="' + total + '" fill="' + light + '"/>' +
      '<path d="' + d + '" fill="' + dark + '"/>' +
      '</svg>'
  }

  return { toSvg: toSvg, moduleCount: moduleCount }
})
