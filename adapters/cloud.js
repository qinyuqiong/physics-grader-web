/**
 * adapters/cloud.js — 云模式适配器（WorkBuddy 云 SDK 浏览器直连）
 *
 * 依据 cloud-service 技能模块规范：
 * - Database: PostgREST/supabase 风格 from().select().insert()…，{data,error} 信封；
 *   insert 绝不传 owner_id（DB DEFAULT auth.uid() + RLS 兜底）。
 * - Storage: users/<uid>/ 私有路径，上传直传、读取签名 URL（600s）。
 * - Auth: 手机 OTP（sendOtp→verifyOtp）/ WorkBuddy 账号（signInWithOAuth+handleWorkBuddyCallback）。
 * - LLM: 仅流式 stream:true；messages[0] 必须应用自带 system；错误按 CloudOpenAIError 前缀分支。
 *
 * 依赖：CDN <script> 全局 WorkBuddyCloud（index.html 引入 @dev 渠道 index.global.js）。
 */
window.CloudAdapters = function (publicConfig) {
  if (!publicConfig || !publicConfig.endpoint || !publicConfig.publishableKey) {
    throw new Error('云模式缺少 publicConfig：请复制 config/publicConfig.example.js 为 config/publicConfig.js 并填入激活返回的真实值')
  }
  const cloud = WorkBuddyCloud.createWorkBuddyCloud({
    endpoint: publicConfig.endpoint,
    oauthRelayBaseUrl: publicConfig.oauthRelayBaseUrl,
    publishableKey: publicConfig.publishableKey,
  })

  function unwrap(res, okEmpty) {
    if (res && res.error) throw new Error(res.error.message || String(res.error))
    const data = res ? res.data : null
    if (!okEmpty && Array.isArray(data) && data.length === 0) return null
    return data
  }

  /* ---------------- Auth ---------------- */
  let pendingOtp = null
  const auth = {
    mode: 'cloud',
    async getSession() {
      const { data: session, error } = await cloud.auth.getSession()
      if (error || !session) return null
      return session
    },
    async sendPhoneCode(phone) {
      if (!/^1\d{10}$/.test(phone)) throw new Error('请输入正确的 11 位手机号')
      const sent = await cloud.auth.sendOtp({ phone })
      if (sent.error) throw new Error(sent.error.message)
      pendingOtp = { phone, ...sent.data }
      return sent.data
    },
    async verifyPhoneCode(phone, code) {
      if (!pendingOtp || pendingOtp.phone !== phone) throw new Error('请先获取验证码')
      const done = await cloud.auth.verifyOtp({
        phone: pendingOtp.phone,
        verificationId: pendingOtp.verificationId,
        isExistingUser: pendingOtp.isExistingUser,
        token: code,
      })
      if (done.error) throw new Error(done.error.message)
      pendingOtp = null
      return done.data
    },
    async signInWithWorkbuddy() {
      const { data, error } = await cloud.auth.signInWithOAuth({
        provider: 'workbuddy',
        redirectTo: location.origin, // 必须站点根路径（静态托管无 history fallback）
      })
      if (error) throw new Error(error.message)
      location.assign(data.url)
    },
    /** 入口分发：仅在有 code/error 时按 provider 调对应回调，否则走正常启动 */
    async restoreAuth() {
      const url = new URL(location.href)
      if (!url.searchParams.has('code') && !url.searchParams.has('error')) {
        return await auth.getSession()
      }
      const provider = url.searchParams.get('provider')
      if (provider !== 'workbuddy' && provider !== 'wechat') {
        throw new Error('授权回调缺少有效的登录方式，请重新登录。')
      }
      const handler = provider === 'workbuddy'
        ? cloud.auth.handleWorkBuddyCallback
        : cloud.auth.handleWechatWebCallback
      if (typeof handler !== 'function') throw new Error('暂时无法使用此方式登录。')
      const { data: session, error } = await handler.call(cloud.auth)
      if (error) throw new Error(error.message)
      if (session) {
        for (const k of ['code', 'state', 'provider']) url.searchParams.delete(k)
        history.replaceState(null, '', url.pathname + url.search + url.hash)
      }
      return session || null
    },
    async signOut() {
      const { error } = await cloud.auth.signOut()
      if (error) throw new Error(error.message)
    },
    onAuthStateChange(cb) {
      return cloud.auth.onAuthStateChange((event, session) => cb(event, session))
    },
  }

  /* ---------------- Db ---------------- */
  const db = {
    mode: 'cloud',
    async listTasks() {
      const { data, error } = await cloud.database.from('tasks').select('*').order('created_at', { ascending: false })
      if (error) throw new Error(error.message)
      return data || []
    },
    async getTask(taskId) {
      const { data, error } = await cloud.database.from('tasks').select('*').eq('task_id', taskId).maybeSingle()
      if (error) throw new Error(error.message)
      return data || null
    },
    async createTask(task) {
      const { data, error } = await cloud.database.from('tasks').insert(task).select()
      if (error) throw new Error(error.message)
      return unwrap({ data, error: null })
    },
    async updateTask(taskId, patch) {
      const { data, error } = await cloud.database.from('tasks').update(patch).eq('task_id', taskId).select()
      if (error) throw new Error(error.message)
      return unwrap({ data, error: null }, true)
    },
    async addStudents(taskId, students) {
      const rows = students.map((s) => Object.assign({}, s, { task_id: taskId }))
      const { data, error } = await cloud.database.from('students').insert(rows).select()
      if (error) throw new Error(error.message)
      return data || []
    },
    async listStudents(taskId) {
      const { data, error } = await cloud.database.from('students').select('*').eq('task_id', taskId).order('idx', { ascending: true })
      if (error) throw new Error(error.message)
      return data || []
    },
    async updateStudent(taskId, idx, patch) {
      const { data, error } = await cloud.database.from('students').update(patch).eq('task_id', taskId).eq('idx', idx).select()
      if (error) throw new Error(error.message)
      return unwrap({ data, error: null }, true)
    },
    async getRoster(classKey) {
      const { data, error } = await cloud.database.from('rosters').select('names').eq('class_key', classKey).maybeSingle()
      if (error) throw new Error(error.message)
      return (data && data.names) || []
    },
    async saveRosterNames(classKey, names) {
      const { error } = await cloud.database.from('rosters').upsert({ class_key: classKey, names })
      if (error) throw new Error(error.message)
      return names
    },
  }

  /* ---------------- Storage ---------------- */
  const storage = {
    mode: 'cloud',
    async uploadImage(relPath, file) {
      const session = await auth.getSession()
      if (!session) throw new Error('请先登录')
      const path = cloud.storage.userPath(session.user.id, relPath)
      const { error } = await cloud.storage.upload(path, file, { contentType: file.type || 'image/jpeg' })
      if (error) throw new Error(error.message)
      return { path }
    },
    async imageUrl(path) {
      const res = await cloud.storage.createSignedUrl(path, 600)
      if (res && res.error) throw new Error(res.error.message)
      const d = res ? res.data : null
      return typeof d === 'string' ? d : (d && (d.url || d.signedUrl)) || null
    },
  }

  /* ---------------- LLM ---------------- */
  const llm = {
    mode: 'cloud',
    async listModels() {
      const models = await cloud.llm.models.list()
      return (models || []).filter((m) => m.disabled !== true)
    },
    /** 流式对话，onDelta 增量回调，返回完整文本。调用方保证 messages[0] 为 system。 */
    async chatStream({ model, messages, responseFormat }, onDelta) {
      let full = ''
      try {
        const stream = cloud.llm.chat.completions.create({
          model,
          messages,
          stream: true,
          response_format: responseFormat,
        })
        for await (const chunk of stream) {
          const delta = chunk.choices && chunk.choices[0] && chunk.choices[0].delta
          if (delta && delta.content) {
            full += delta.content
            if (onDelta) onDelta(delta.content)
          }
        }
      } catch (err) {
        const code = err && err.error && err.error.code
        if (code === 'quota_rate_limited') {
          const e = new Error('触发限流，请稍候重试')
          e.retryAfterMs = err.retryAfterMs
          throw e
        }
        throw new Error((err && err.error && err.error.message) || '模型调用失败')
      }
      return full
    },
  }

  /* ---------------- Config（设置） ----------------
   * 云模式的凭据由平台管理（publishableKey 是公开的，不是秘密），不可在此修改；
   * 判分参数是本机偏好，存在 localStorage，换浏览器不跟随。 */
  const SETTINGS_KEY = 'grader.localSettings'
  const DEFAULT_GRADING = { concurrency: 3, maxRetries: 3, baseDelayMs: 1000 }
  function loadLocalSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY)
      const j = raw ? JSON.parse(raw) : {}
      return j && typeof j === 'object' ? j : {}
    } catch (e) { return {} }
  }
  const config = {
    mode: 'cloud',
    async get() {
      const local = loadLocalSettings()
      return {
        llm: { base: '', model: '', apiKeySet: false, apiKeyMasked: '（由平台管理）' },
        grading: Object.assign({}, DEFAULT_GRADING, local.grading || {}),
        sources: { llm: { base: 'platform', model: 'platform', apiKey: 'platform' } },
        editable: false,
        cloud: true,
      }
    },
    async save(patch) {
      const p = patch || {}
      const llm = p.llm || {}
      if (llm.base || llm.model || llm.apiKey || llm.clearApiKey) {
        throw new Error('云模式的模型凭据由平台管理，此处只能调整判分参数')
      }
      const local = loadLocalSettings()
      local.grading = Object.assign({}, DEFAULT_GRADING, local.grading || {}, p.grading || {})
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(local)) } catch (e) { /* 隐私模式忽略 */ }
      return config.get()
    },
  }

  return { auth, db, storage, llm, config, _cloud: cloud }
}
