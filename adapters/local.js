/**
 * adapters/local.js — 自部署模式适配器（同源 Python 服务 server/app.py）
 *
 * 与 cloud.js 同一套接口契约；Db/Storage/Auth 走 /api/*，LLM 走 /api/llm/chat（SSE 流式转发，
 * Key 由服务端环境变量持有，严禁入前端）。
 */
window.LocalAdapters = function () {
  const base = (window.APP_CONFIG && window.APP_CONFIG.selfhost && window.APP_CONFIG.selfhost.apiBase) || ''
  // 推理模型（如 deepseek-flash）的 reasoning_content 也计入 completion 预算，
  // 不显式给上限时正文可能被推理内容挤空（finish_reason=length、content=""）。
  const DEFAULT_MAX_TOKENS = 8000

  async function api(path, opts) {
    const res = await fetch(base + path, Object.assign({ credentials: 'include' }, opts))
    if (!res.ok) {
      let msg = '请求失败 (' + res.status + ')'
      const err = new Error(msg)
      try {
        const j = await res.json()
        if (j && j.error) { err.message = j.error; msg = j.error }
        if (j && j.errors) err.errors = j.errors // 字段级错误（设置页用）
        if (j && j.setupRequired) err.setupRequired = true // 未设口令：前端切到设置界面
      } catch (e) { /* ignore */ }
      throw err
    }
    return res
  }
  async function apiJson(path, opts) {
    const res = await api(path, opts)
    return res.json()
  }

  /* ---------------- Auth ---------------- */
  const auth = {
    mode: 'selfhost',
    async getSession() {
      const j = await apiJson('/api/session')
      return j.signedIn ? { user: { id: 'local', name: '本地教师' } } : null
    },
    async signInWithPassword(password) {
      const j = await apiJson('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      })
      if (!j.signedIn) throw new Error(j.error || '口令错误')
      return { user: { id: 'local', name: '本地教师' } }
    },
    /** 首次设置口令前先查状态：未初始化时前端显示「设置口令」而不是登录框 */
    async setupState() { return apiJson('/api/setup/state') },
    /** 首次设置口令（成功后服务端直接下发会话，无需再登录） */
    async setupPassword(password) {
      const j = await apiJson('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      })
      if (!j.ok) throw new Error(j.error || '设置口令失败')
      return { user: { id: 'local', name: '本地教师' } }
    },
    async restoreAuth() { return auth.getSession() },
    async signOut() { await apiJson('/api/session', { method: 'DELETE' }) },
    onAuthStateChange() { return () => {} },
  }

  /* ---------------- Db ---------------- */
  const db = {
    mode: 'selfhost',
    async listTasks() { return apiJson('/api/db/tasks') },
    async getTask(taskId) { return apiJson('/api/db/tasks/' + encodeURIComponent(taskId)) },
    async createTask(task) { return apiJson('/api/db/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(task) }) },
    async updateTask(taskId, patch) { return apiJson('/api/db/tasks/' + encodeURIComponent(taskId), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }) },
    async addStudents(taskId, students) { return apiJson('/api/db/tasks/' + encodeURIComponent(taskId) + '/students', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ students }) }) },
    async listStudents(taskId) { return apiJson('/api/db/tasks/' + encodeURIComponent(taskId) + '/students') },
    async updateStudent(taskId, idx, patch) { return apiJson('/api/db/tasks/' + encodeURIComponent(taskId) + '/students/' + idx, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }) },
    async getRoster(classKey) { const j = await apiJson('/api/db/rosters/' + encodeURIComponent(classKey)); return j.names || [] },
    async saveRosterNames(classKey, names) { const j = await apiJson('/api/db/rosters/' + encodeURIComponent(classKey), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ names }) }); return j.names || [] },
  }

  /* ---------------- Storage ---------------- */
  const storage = {
    mode: 'selfhost',
    async uploadImage(relPath, file) {
      const fd = new FormData()
      fd.append('path', relPath)
      fd.append('file', file, file.name || 'image.jpg')
      const j = await apiJson('/api/files', { method: 'POST', body: fd })
      return { path: j.path }
    },
    imageUrl(path) { return base + '/api/files/' + path },
  }

  /* ---------------- LLM ---------------- */
  const llm = {
    mode: 'selfhost',
    async listModels() {
      const j = await apiJson('/api/llm/models')
      return j.models || []
    },
    async chatStream({ model, messages, responseFormat, maxTokens }, onDelta) {
      const res = await api('/api/llm/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages,
          response_format: responseFormat,
          max_tokens: maxTokens || DEFAULT_MAX_TOKENS,
          stream: true,
        }),
      })
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let full = ''
      let buf = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let nl
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (payload === '[DONE]') continue
          try {
            const j = JSON.parse(payload)
            const delta = j.choices && j.choices[0] && j.choices[0].delta
            if (delta && delta.content) {
              full += delta.content
              if (onDelta) onDelta(delta.content)
            }
          } catch (e) { /* 半行容错 */ }
        }
      }
      return full
    },
  }

  /* ---------------- Config（设置：LLM 凭据与判分参数） ----------------
   * 凭据保存在服务端 data/settings.json（0600），前端只拿到掩码；
   * 保存后立即生效，无需重启服务。 */
  const config = {
    mode: 'selfhost',
    async get() { return apiJson('/api/settings') },
    async save(patch) {
      return apiJson('/api/settings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      })
    },
  }

  return { auth, db, storage, llm, config }
}
