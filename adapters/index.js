/**
 * adapters/index.js — 适配层入口（惰性初始化）：按 APP_CONFIG.mode 选择云/本地实现。
 * 判分 worker 与 UI 只面向本文件暴露的统一接口，不感知后端差异。
 */
(function () {
  window.getAdapters = function () {
    if (window.__adapters) return window.__adapters
    const mode = (window.APP_CONFIG && window.APP_CONFIG.mode) || 'selfhost'
    let impl
    if (mode === 'cloud') {
      impl = window.CloudAdapters(window.PUBLIC_CONFIG)
    } else if (mode === 'selfhost') {
      impl = window.LocalAdapters()
    } else {
      throw new Error("未知 mode: '" + mode + "'（应为 'cloud' 或 'selfhost'）")
    }
    window.__adapters = impl
    window.APP_MODE = mode
    return impl
  }
})()
