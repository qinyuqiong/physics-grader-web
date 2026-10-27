/**
 * config.js — 全局配置（模式开关 + 各适配器参数）
 *
 * mode: 'selfhost' = 自部署模式（同源 Python 服务，开发/局域网/学校服务器）
 *       'cloud'   = 云模式（WorkBuddy 云 SDK 浏览器直连，需 config/publicConfig.js 真实值）
 *
 * 模式按访问域名自动判定（一份代码双部署共存）：
 *   - hostname 以 .app.workbuddy.host 结尾 → cloud（平台预留域名，Origin 精确匹配）
 *   - 其余（localhost / 局域网 IP / file://） → selfhost
 * 临时强制：URL 加 ?mode=cloud 或 ?mode=selfhost（调试用，不改变默认行为）
 * adapters/ 按 mode 选择实现，判分 worker 代码两模式共用。
 */
window.APP_CONFIG = {
  mode: (function () {
    var forced = null
    try {
      forced = new URLSearchParams(window.location.search).get('mode')
    } catch (e) { /* 老浏览器或非标准环境忽略 */ }
    if (forced === 'cloud' || forced === 'selfhost') return forced
    var host = (window.location && window.location.hostname) || ''
    return /\.app\.workbuddy\.host$/i.test(host) ? 'cloud' : 'selfhost'
  })(),

  selfhost: {
    apiBase: '', // 空 = 同源（server/app.py 同端口服务）
  },

  cloud: {
    // publicConfig 由 config/publicConfig.js 提供（激活后填入真实值，该文件已 gitignore）
    publicConfig: null,
  },

  upload: {
    maxEdge: 1600,     // 客户端压缩长边
    quality: 0.85,     // JPEG 质量
    concurrency: 4,    // 并行上传并发
  },

  grading: {
    concurrency: 3,    // 判分并发池
    maxRetries: 3,     // 失败重试次数（指数退避）
    baseDelayMs: 1000,
  },
}

// publicConfig.js 加载失败（selfhost 模式未部署该文件）时保持 null，cloud 模式会明确报错
window.PUBLIC_CONFIG = window.PUBLIC_CONFIG || null
