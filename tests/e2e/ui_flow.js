/* P1-2 本地 UI 全链路测试（Playwright 无头）：
 * 真实 server/app.py + mock LLM 上游 + 真实浏览器点击
 * 覆盖：登录 → 4 步向导（旋转/删除反馈）→ 提交 → 详情 → 闸门通过/不通过/确认框取消
 *       → 重新校验通过 → 开始判分 → 进度条 → 落库刷新 → 收尾断言
 */
const { chromium } = require('playwright')
const fs = require('fs')
const { writeFixtures } = require('./fixtures')

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:8731'
const FIX = process.env.E2E_DIR || require('path').join(require('os').tmpdir(), 'p1ui')
const MOCK = process.env.E2E_MOCK || 'http://127.0.0.1:8812'
const SHOT = FIX + '/ui-after-grade.png'
const PASSWORD = process.env.E2E_PASSWORD || 'local-test'
writeFixtures(FIX)

let passed = 0, failed = 0
const failures = []
function check(name, cond, detail) {
  if (cond) { passed++; console.log('  ok  ' + name) }
  else { failed++; failures.push(name); console.log('  FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}

/** 切换 mock 闸门结果（UI 测试专用控制端点） */
async function setMockGate(v) {
  const res = await fetch(MOCK + '/mock/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gateMatch: v }),
  })
  if (!res.ok) throw new Error('mock config 失败: ' + res.status)
}

/** 设置判分响应延迟（毫秒），用于观察/中断判分进度 */
async function setMockDelay(ms) {
  const res = await fetch(MOCK + '/mock/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gradingDelayMs: ms }),
  })
  if (!res.ok) throw new Error('mock delay 设置失败: ' + res.status)
}

/** 设置 mock 返回的姓名置信度（P1-5 复核测试） */
async function setMockConfidence(v) {
  const res = await fetch(MOCK + '/mock/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nameConfidence: v }),
  })
  if (!res.ok) throw new Error('mock confidence 设置失败: ' + res.status)
}

/** 打开名册页并等异步加载完成（避免 fill 被回填覆盖） */
async function openRosterAndWait(page) {
  await page.click('#btnRosterNav')
  await page.waitForSelector('#view-roster:not(.hidden)', { timeout: 8000 })
  await page.waitForTimeout(500)
}

/** 设置某班名册：先确定班级并等 change 触发的载入完成，再填名单保存 */
async function setRoster(page, cls, names) {
  await openRosterAndWait(page)
  await page.fill('#rosterClass', cls)
  await page.keyboard.press('Tab') // 失焦触发 change → 载入该班名册
  await page.waitForTimeout(600)
  await page.fill('#rosterNames', names)
  await page.click('#btnSaveRoster')
  await page.waitForFunction(function () {
    return document.querySelector('#toast').textContent.indexOf('名册已保存') > -1
  })
}

;(async () => {
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const jsErrors = []
  const badResponses = []
  page.on('pageerror', (e) => jsErrors.push(String(e.message || e)))
  page.on('response', (r) => {
    // favicon 与 config/publicConfig.js（selfhost 设计内 404）除外
    if (r.status() >= 400 && r.url().indexOf('favicon') === -1 &&
        r.url().indexOf('publicConfig.js') === -1) {
      badResponses.push(r.status() + ' ' + r.url().slice(0, 120))
    }
  })

  try {
    // —— 登录 ——
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('#loginLocal:not(.hidden)', { timeout: 10000 })
    await page.waitForSelector('#modeBadge:not(.hidden)', { timeout: 5000 })
    check('boot 完成且模式徽章=自部署', (await page.textContent('#modeBadge')).includes('自部署'))

    // ================= P3-1：视觉令牌已生效（防回退成通用样式） =================
    var design = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement)
      const body = getComputedStyle(document.body)
      const btn = document.querySelector('#btnNewTask')
      const badge = document.querySelector('#modeBadge')
      const bs = getComputedStyle(btn)
      return {
        accent: root.getPropertyValue('--accent').trim(),
        ink: root.getPropertyValue('--ink').trim(),
        radiusToken: root.getPropertyValue('--r').trim(),
        bodyImage: body.backgroundImage,
        btnRadius: bs.borderTopLeftRadius,
        btnMinH: bs.minHeight,
        badgeFont: getComputedStyle(badge).fontFamily,
        bodyFont: body.fontFamily,
      }
    })
    check('设计令牌就位（--accent=#17456e / --ink=#14181b / --r=3px）',
      design.accent === '#17456e' && design.ink === '#14181b' && design.radiusToken === '3px',
      JSON.stringify(design).slice(0, 160))
    check('纸面网格氛围层已应用（repeating-linear-gradient）',
      design.bodyImage.indexOf('repeating-linear-gradient') > -1, design.bodyImage.slice(0, 60))
    check('按钮走令牌圆角 3px（非 8~12px 圆角 SaaS 观感）', design.btnRadius === '3px', design.btnRadius)
    check('主按钮触控高度 ≥36px（窄屏升 44px）',
      parseFloat(design.btnMinH) >= 36, design.btnMinH)
    check('状态徽标使用等宽字体（仪表盘读数感）',
      /Mono|monospace|Consolas/i.test(design.badgeFont), design.badgeFont)
    check('正文不依赖 CDN 字体（离线可用）',
      /Source Han Sans|Noto Sans|PingFang|Microsoft YaHei/.test(design.bodyFont) &&
      !/https?:/.test(design.bodyFont), design.bodyFont)
    await page.fill('#password', PASSWORD)
    await page.click('#btnPwdLogin')
    await page.waitForSelector('#view-tasks:not(.hidden)', { timeout: 8000 })
    check('登录成功进入任务列表', true)

    // 测试隔离：清空历史名册，避免首轮判分被「缺交确认」自动弹窗打断
    await setRoster(page, '本地测试班', '')
    check('清空历史名册（测试隔离）', true)
    await page.click('#btnRosterBack')
    await page.waitForSelector('#view-tasks:not(.hidden)', { timeout: 8000 })

    // —— 新建任务（4 步向导）——
    await page.click('#btnNewTask')
    await page.fill('#className', '本地测试班')
    await page.fill('#hwCount', '1')
    await page.click('#toStep2')
    await page.setInputFiles('#stdFile', [FIX + '/std1.png', FIX + '/std2.png'])
    await page.waitForSelector('#stdThumbs .thumb img')
    check('答案图缩略图渲染 2 张', (await page.$$('#stdThumbs .thumb')).length === 2)

    // 旋转跟随（回归：缩略图曾不随旋转变化）
    await page.click('#stdThumbs .thumb [data-act=rot]')
    var rotStyle = await page.$eval('#stdThumbs .thumb img', function (el) { return el.style.transform })
    check('答案图旋转 90° 缩略图跟随', /rotate\(90deg\)/.test(rotStyle), rotStyle)
    check('旋转按钮显示 90°', (await page.textContent('#stdThumbs .thumb [data-act=rot]')).indexOf('90') > -1)
    await page.click('#stdThumbs .thumb [data-act=rot]')
    rotStyle = await page.$eval('#stdThumbs .thumb img', function (el) { return el.style.transform })
    check('再旋一次 180° 跟随', /rotate\(180deg\)/.test(rotStyle), rotStyle)
    await page.click('#stdThumbs .thumb [data-act=rot]') // 270°
    await page.click('#stdThumbs .thumb [data-act=rot]') // 回 0°

    // 删除反馈（回归：姓名图删除曾不生效 + 裂图）
    await page.click('#stdThumbs .thumb [data-act=del]')
    await page.waitForFunction(function () { return document.querySelectorAll('#stdThumbs .thumb').length === 1 })
    check('删除答案图后 UI 实时减少', true)

    await page.click('#toStep3')

    // 学生 1：文本姓名 + 姓名图 + 2 张作业图
    await page.fill('#stuName', '张三')
    await page.click('#btnAddStu')
    await page.setInputFiles('[data-addname="0"]', FIX + '/name.png')
    await page.setInputFiles('[data-addhw="0"]', [FIX + '/hw.png', FIX + '/hw.png'])
    await page.waitForFunction(function () {
      var stu = document.querySelectorAll('#stuList .stu')[0]
      return stu && stu.querySelectorAll('.thumb[data-kind=hw]').length === 2
    })
    await page.click('#stuList .thumb[data-kind=name] [data-act=rot]')
    var nameRot = await page.$eval('#stuList .thumb[data-kind=name] img', function (el) { return el.style.transform })
    check('姓名图旋转 90° 缩略图跟随', /rotate\(90deg\)/.test(nameRot), nameRot)
    await page.click('#stuList .thumb[data-kind=name] [data-act=del]')
    await page.waitForFunction(function () {
      var el = document.querySelector('#stuList .thumb[data-kind=name]')
      return el && el.textContent.indexOf('未传姓名图') > -1
    })
    check('删除姓名图后 UI 回到「未传姓名图」占位', true)
    await page.click('#stuList .thumb[data-kind=hw] [data-act=del]')
    await page.waitForFunction(function () {
      var stu = document.querySelectorAll('#stuList .stu')[0]
      return stu && stu.querySelectorAll('.thumb[data-kind=hw]').length === 1
    })
    check('删除作业图后 UI 实时减少', true)

    // 学生 2：无姓名（待识别）+ 作业图
    await page.click('#btnAddStu')
    await page.setInputFiles('[data-addhw="1"]', FIX + '/hw.png')
    await page.waitForFunction(function () { return document.querySelectorAll('#stuList .stu').length === 2 })
    check('学生列表 2 人', (await page.$$('#stuList .stu')).length === 2)
    check('学生 2 显示待识别', (await page.textContent('#stuList')).includes('待识别'))
    var broken = await page.$$eval('#stuList img, #stdThumbs img', function (els) {
      return els.filter(function (e) { return e.complete && e.naturalWidth === 0 }).length
    })
    check('删除/旋转后无裂图', broken === 0, 'broken=' + broken)
    await page.click('#toStep4')

    var summary = await page.textContent('#summaryTable')
    check('汇总表含班级与学生数', summary.includes('本地测试班') && summary.includes('2 人'), summary.slice(0, 80))

    // —— 提交（压缩 + 并行直传）——
    await page.click('#btnSubmit')
    await page.waitForSelector('#view-tasks:not(.hidden)', { timeout: 20000 })
    await page.waitForSelector('#taskRows [data-open]', { timeout: 8000 })
    check('任务进入列表（本地测试班）', (await page.textContent('#taskRows')).includes('本地测试班'))

    // —— 详情 ——
    await page.click('#taskRows [data-open]')
    await page.waitForSelector('#btnGate:not(.hidden)', { timeout: 8000 })
    check('详情页显示「校验答案」「开始判分」按钮', await page.$eval('#btnGrade', function (el) { return !el.classList.contains('hidden') }))
    var stdImgs = await page.$$('#stdImgs img')
    check('详情页答案图渲染（向导删过 1 张，应为 1 张）', stdImgs.length === 1, 'got ' + stdImgs.length)

    // —— 闸门：通过（M3 / P1-2）——
    await page.click('#btnGate')
    await page.waitForFunction(function () {
      var s = document.querySelector('#taskStatus')
      return s && /就绪|已出分/.test(s.textContent)
    }, { timeout: 40000 })
    check('闸门通过 → 任务状态=就绪', (await page.textContent('#taskStatus')).includes('就绪'))
    var gateText = await page.textContent('#gateResult')
    check('闸门结果卡：通过 + 抽样人数', gateText.includes('校验通过') && gateText.includes('抽样'), gateText.slice(0, 80))
    check('阶段条：闸门段已完成', (await page.$$('#taskStages span.done')).length >= 2)

    // —— 闸门：不通过（切换 mock 后重跑）——
    await setMockGate(false)
    await page.click('#btnGate')
    await page.waitForFunction(function () {
      return document.querySelector('#taskStatus').textContent.indexOf('闸门未过') > -1
    }, { timeout: 40000 })
    check('闸门未通过 → 状态=闸门未过', true)
    var badText = await page.textContent('#gateResult')
    check('展示不符证据与原因', badText.includes('校验未通过') && badText.includes('不符'), badText.slice(0, 100))

    // 闸门未过点「开始判分」→ 确认框 → 取消 → 不判分
    await page.click('#btnGrade')
    await page.waitForSelector('#modal:not(.hidden)', { timeout: 8000 })
    check('闸门未过时点判分弹确认框', true)
    check('确认框展示不符原因', /不符|不一致/.test(await page.textContent('#modalBody')))
    await page.click('#modalCancel')
    await page.waitForFunction(function () { return document.querySelector('#modal').classList.contains('hidden') }, { timeout: 8000 })
    await page.waitForTimeout(400)
    check('取消后未开始判分（状态仍闸门未过）', (await page.textContent('#taskStatus')).includes('闸门未过'))

    // —— 恢复通过，重新校验 → 判分 ——
    await setMockGate(true)
    await page.click('#btnGate')
    await page.waitForFunction(function () {
      return document.querySelector('#taskStatus').textContent.indexOf('就绪') > -1
    }, { timeout: 40000 })
    check('修正后重新校验通过', true)

    // —— 判分 ——
    await page.click('#btnGrade')
    await page.waitForSelector('#gradeProgress:not(.hidden)', { timeout: 8000 })
    check('判分进度条出现', true)
    await page.waitForFunction(
      function () {
        var b = document.querySelector('#btnGrade')
        return b && !b.disabled && b.textContent.indexOf('判分中') === -1
      },
      { timeout: 60000 }
    )
    var toastText = await page.textContent('#toast')
    check('完成 Toast（成功 2 失败 0 跳过 0）', /判分完成：成功 2，失败 0，跳过 0/.test(toastText), toastText)

    await page.waitForSelector('#stuDetail .st.graded', { timeout: 8000 })
    var stuText = await page.textContent('#stuDetail')
    check('学生卡片状态=已出分', stuText.includes('已出分'))
    check('学生卡片显示得分 5 / 10', /5\s*\/\s*10/.test(stuText))
    check('学生 2 识别名=李柯（待识别→已填）', stuText.includes('李柯'))
    check('学生 1 保留教师姓名张三', stuText.includes('张三'))
    check('任务状态=已出分', (await page.textContent('#taskStatus')).includes('已出分'))
    check('阶段条全部走完（6 段中 5 done）', (await page.$$('#taskStages span.done')).length === 5)
    check('已出分任务隐藏校验/判分按钮', await page.$eval('#btnGate', function (el) { return el.classList.contains('hidden') }))
    check('已出分仍显示闸门通过结果', (await page.textContent('#gateResult')).includes('校验通过'))

    // ================= P1-4：名册 + 缺交确认 =================
    await setRoster(page, '本地测试班', '张三\n缺交甲\n缺交乙')
    check('名册保存成功（3 人）', (await page.textContent('#rosterCount')).indexOf('3 人') > -1)

    // 刷新后名册仍在（持久化）
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('#view-tasks:not(.hidden)', { timeout: 15000 })
    await openRosterAndWait(page)
    await page.waitForFunction(function () {
      var ta = document.querySelector('#rosterNames')
      return ta && ta.value.indexOf('缺交甲') > -1
    }, { timeout: 10000 })
    check('刷新后名册持久化（3 人）', (await page.textContent('#rosterCount')).indexOf('3 人') > -1)

    await page.click('#btnRosterBack')
    await page.waitForSelector('#view-tasks:not(.hidden)', { timeout: 8000 })
    await page.click('#taskRows [data-open]')
    await page.waitForSelector('#btnAbsent:not(.hidden)', { timeout: 8000 })
    check('详情页显示「缺交确认」按钮', true)
    await page.click('#btnAbsent')
    await page.waitForSelector('#modal:not(.hidden)', { timeout: 8000 })
    var absentModalText = await page.textContent('#modalBody')
    check('缺交弹窗列出名册未提交者（缺交甲/缺交乙）',
      absentModalText.includes('缺交甲') && absentModalText.includes('缺交乙'), absentModalText.slice(0, 80))
    check('已提交学生不在缺交候选（张三）', absentModalText.indexOf('张三') === -1)
    await page.click('#modalOk')
    await page.waitForFunction(function () {
      return document.querySelector('#absentBox').textContent.indexOf('缺交甲') > -1
    }, { timeout: 8000 })
    var absentText = await page.textContent('#absentBox')
    check('缺交名单卡片显示 2 人', absentText.includes('（2 人）') && absentText.includes('缺交乙'), absentText.slice(0, 60))
    check('含缺交的全班正确率 25.0%（10/40）', absentText.indexOf('25.0%') > -1, absentText.slice(-80))

    // ================= P1-3：进度实时化 + 刷新恢复 =================
    await setMockDelay(800)
    await page.click('#btnBackTasks')
    await page.waitForSelector('#view-tasks:not(.hidden)', { timeout: 8000 })
    await page.click('#btnNewTask')
    await page.fill('#className', '进度测试班')
    await page.fill('#hwCount', '1')
    await page.click('#toStep2')
    await page.setInputFiles('#stdFile', [FIX + '/std1.png'])
    await page.waitForSelector('#stdThumbs .thumb img')
    await page.click('#toStep3')
    for (var si = 0; si < 6; si++) {
      await page.click('#btnAddStu')
      await page.setInputFiles('[data-addhw="' + si + '"]', FIX + '/hw.png')
    }
    await page.waitForFunction(function () { return document.querySelectorAll('#stuList .stu').length === 6 })
    await page.click('#toStep4')
    await page.click('#btnSubmit')
    await page.waitForSelector('#view-tasks:not(.hidden)', { timeout: 30000 })
    await page.waitForSelector('#taskRows [data-open]', { timeout: 8000 })
    check('新建 6 人任务进入列表', (await page.textContent('#taskRows')).includes('进度测试班'))
    await page.click('#taskRows [data-open]')
    await page.waitForSelector('#btnGrade:not(.hidden)', { timeout: 8000 })

    // 名册 + 判分前自动核对缺交（plan M2）
    await setRoster(page, '进度测试班', '缺交丙\n缺交丁')
    await page.click('#btnRosterBack')
    await page.waitForSelector('#view-task:not(.hidden)', { timeout: 8000 })

    await page.click('#btnGrade')
    await page.waitForSelector('#modal:not(.hidden)', { timeout: 10000 })
    check('判分前自动弹出缺交确认（名册有未提交者）',
      (await page.textContent('#modalBody')).indexOf('缺交丙') > -1)
    await page.click('#modalOk')
    await page.waitForFunction(function () {
      var c = document.querySelector('#gradeCount')
      return c && /^[1-5] \/ 6$/.test(c.textContent.trim())
    }, { timeout: 40000 })
    check('判分中进度可见（部分完成）', true, (await page.textContent('#gradeCount')).trim())
    check('判分中顶部状态实时切换为「判分中」', (await page.textContent('#taskStatus')).includes('判分中'))
    var gradedLive = (await page.$$('#stuDetail .st.graded')).length
    check('判分中学生卡片逐生更新（≥1 已出分）', gradedLive >= 1, 'graded=' + gradedLive)
    await page.screenshot({ path: FIX + '/ui-progress-mid.png' })

    // 列表页显示 判分中 x/6
    await page.click('#btnBackTasks')
    await page.waitForSelector('#view-tasks:not(.hidden)', { timeout: 8000 })
    await page.waitForFunction(function () {
      return /判分中\s*\d+\/6/.test(document.querySelector('#taskRows').textContent)
    }, { timeout: 15000 })
    check('列表状态列显示「判分中 x/6」', true)

    // 刷新页面（判分中断）→ 重进详情：进度保留 + 可继续提示
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('#view-tasks:not(.hidden)', { timeout: 15000 })
    await page.waitForSelector('#taskRows [data-open]', { timeout: 8000 })
    await page.click('#taskRows [data-open]')
    await page.waitForFunction(function () {
      return !document.querySelector('#gradeProgress').classList.contains('hidden')
    }, { timeout: 15000 })
    var resumedCount = (await page.textContent('#gradeCount')).trim()
    check('刷新后进度条保留（done/total 仍为 x/6）', /^[1-6] \/ 6$/.test(resumedCount), resumedCount)
    var resumeLabel = await page.textContent('#gradeLabel')
    check('刷新后提示可继续判分', /刷新|继续|中断/.test(resumeLabel), resumeLabel)
    await page.screenshot({ path: FIX + '/ui-progress-resumed.png' })

    // 续判：跳过已完成 → 全部出分
    await page.click('#btnGrade')
    await page.waitForFunction(function () {
      var b = document.querySelector('#btnGrade')
      return b && !b.disabled && b.textContent.indexOf('判分中') === -1
    }, { timeout: 60000 })
    var toast2 = await page.textContent('#toast')
    check('续判完成且有跳过', /判分完成：成功 \d+，失败 0，跳过 [1-5]/.test(toast2), toast2)
    await page.waitForFunction(function () {
      return document.querySelectorAll('#stuDetail .st.graded').length === 6
    }, { timeout: 20000 })
    check('6 名学生全部已出分', true)
    await setMockDelay(0)
    await page.waitForFunction(function () {
      var b = document.querySelector('#reviewBox')
      return b && b.textContent.indexOf('人工复核') > -1
    }, null, { timeout: 20000 })
    check('高置信度任务显示「无需复核」', (await page.textContent('#reviewBox')).includes('无需复核'))

    // ================= P1-5：人工复核 =================
    await setMockConfidence('low')
    await page.click('#btnBackTasks')
    await page.waitForSelector('#view-tasks:not(.hidden)', { timeout: 8000 })
    await page.click('#btnNewTask')
    await page.fill('#className', '复核测试班')
    await page.fill('#hwCount', '1')
    await page.click('#toStep2')
    await page.setInputFiles('#stdFile', [FIX + '/std1.png'])
    await page.waitForSelector('#stdThumbs .thumb img')
    await page.click('#toStep3')
    for (var ri = 0; ri < 2; ri++) {
      await page.click('#btnAddStu')
      await page.setInputFiles('[data-addhw="' + ri + '"]', FIX + '/hw.png')
    }
    await page.waitForFunction(function () { return document.querySelectorAll('#stuList .stu').length === 2 })
    await page.click('#toStep4')
    await page.click('#btnSubmit')
    await page.waitForSelector('#view-tasks:not(.hidden)', { timeout: 30000 })
    await page.waitForSelector('#taskRows [data-open]', { timeout: 8000 })
    await page.click('#taskRows [data-open]')
    await page.waitForSelector('#btnGrade:not(.hidden)', { timeout: 8000 })
    await page.click('#btnGrade')
    await page.waitForFunction(function () {
      var b = document.querySelector('#btnGrade')
      return b && !b.disabled && b.textContent.indexOf('判分中') === -1
    }, { timeout: 60000 })
    // 判分结束会触发一次详情刷新，等复核卡重绘后再断言
    await page.waitForFunction(function () {
      return document.querySelector('#reviewBox').textContent.indexOf('人工复核（2 人）') > -1
    }, null, { timeout: 20000 })
    var reviewText = await page.textContent('#reviewBox')
    check('低置信度任务进入复核列表（2 人）', reviewText.includes('人工复核（2 人）'), reviewText.slice(0, 60))
    check('复核项标注「姓名待确认」', reviewText.includes('姓名待确认'))

    // 改分：第 1 人第 1 题 5 → 8 分（改分并确认姓名后该生移出复核）
    await page.click('#reviewBox [data-review="1"]')
    await page.waitForSelector('#modal:not(.hidden)', { timeout: 8000 })
    check('改分弹窗展示逐题明细', (await page.textContent('#modalBody')).includes('标准答案'))
    await page.fill('#modalBody [data-rv-score="0"]', '8')
    check('总分实时重算为 8', (await page.textContent('#rvTotal')).trim() === '8')
    await page.click('#modalOk')
    await page.waitForFunction(function () {
      return document.querySelector('#reviewBox').textContent.indexOf('人工复核（1 人）') > -1
    }, null, { timeout: 15000 })
    check('改分并确认姓名后该生移出复核（剩 1 人）', true)
    check('学生卡片显示改后得分 8 / 10', (await page.textContent('#stuDetail')).indexOf('8 / 10') > -1)
    var afterEditText = await page.textContent('#absentBox')
    check('全班正确率随改分更新为 65.0%（13/20）', afterEditText.includes('65.0%'), afterEditText.slice(-60))

    // 第 2 人：确认姓名（不改分）→ 复核清空
    await page.click('#reviewBox [data-review="2"]')
    await page.waitForSelector('#modal:not(.hidden)', { timeout: 8000 })
    await page.fill('#rvName', '王小明')
    await page.click('#modalOk')
    await page.waitForFunction(function () {
      return document.querySelector('#reviewBox').textContent.indexOf('无需复核') > -1
    }, null, { timeout: 15000 })
    check('复核清空后显示「无需复核」', true)
    check('姓名确认已落库（王小明）', (await page.textContent('#stuDetail')).includes('王小明'))

    // 定稿：写 class_summary
    await page.click('#btnFinalize')
    await page.waitForFunction(function () {
      return document.querySelector('#toast').textContent.indexOf('已定稿') > -1
    }, { timeout: 10000 })
    check('定稿 Toast 含正确率 65.0%', (await page.textContent('#toast')).indexOf('65.0%') > -1)
    var cs = await page.evaluate(async () => {
      const id = document.querySelector('#taskTitle').textContent.trim()
      const r = await fetch('/api/db/tasks/' + encodeURIComponent(id))
      const t = await r.json()
      return t.class_summary
    })
    check('定稿写入 class_summary（overallAccuracy=0.65）',
      !!cs && Math.abs(cs.overallAccuracy - 0.65) < 1e-9, JSON.stringify(cs || {}).slice(0, 120))
    check('class_summary 含定稿元信息（2 已判 / 0 缺交 / finalizedAt）',
      !!cs && cs.gradedCount === 2 && cs.absentCount === 0 && !!cs.finalizedAt)
    await setMockConfidence('high')

    // ================= P2-1：班级学情报告 =================
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE })
    await page.click('#btnReport')
    await page.waitForSelector('#view-report:not(.hidden)', { timeout: 8000 })
    await page.waitForFunction(function () {
      return document.querySelector('#reportBody').textContent.indexOf('概览') > -1
    }, null, { timeout: 8000 })
    var repText = await page.textContent('#reportBody')
    check('报告概览：全班正确率 65.0%', repText.includes('65.0%'), repText.slice(0, 120))
    check('报告概览：平均分 6.5（满分 10）', repText.includes('6.5') && repText.includes('满分 10'))
    check('报告概览：及格率 50.0%（8/10 及格、5/10 不及格）', repText.includes('50.0%'))
    check('报告概览：已判 2 / 名单 2、缺交 0、未判 0', /\b2\s*\/\s*2\b/.test(repText))
    check('需重讲题：第2题 错误率 100.0%', repText.includes('第2题') && repText.includes('100.0%'))
    var qRows = await page.$$('#reportBody table.tb tbody tr')
    check('逐题表 2 行且最难题目在前（第2题）',
      qRows.length === 2 && (await qRows[0].textContent()).trim().indexOf('2') === 0, 'rows=' + qRows.length)
    check('薄弱学生列出王小明（5/10）', repText.includes('王小明') && repText.includes('5/10'))
    check('未标记缺交时给出提示', repText.includes('未标记缺交'))
    var reportStyle = await page.evaluate(() => {
      const stat = document.querySelector('#reportBody .stat b')
      const card = document.querySelector('#reportBody .card')
      const numCell = document.querySelector('#reportBody .tb td.num')
      return {
        statFont: getComputedStyle(stat).fontFamily,
        statNums: getComputedStyle(stat).fontVariantNumeric,
        statSize: getComputedStyle(stat).fontSize,
        counter: getComputedStyle(card).counterIncrement,
        numCellFont: numCell ? getComputedStyle(numCell).fontFamily : '',
      }
    })
    check('统计读数等宽 + tabular-nums（数字对齐不跳动）',
      /Mono|monospace|Consolas/i.test(reportStyle.statFont) &&
      reportStyle.statNums.indexOf('tabular-nums') > -1, JSON.stringify(reportStyle).slice(0, 140))
    check('统计读数 26px（仪表盘主读数）', reportStyle.statSize === '26px', reportStyle.statSize)
    check('报告卡带序号计数（01/02/03…）',
      reportStyle.counter.indexOf('rep') > -1, reportStyle.counter)
    check('逐题表数值列等宽字体',
      /Mono|monospace|Consolas/i.test(reportStyle.numCellFont), reportStyle.numCellFont)
    check('打印入口存在（走浏览器打印，含专用打印样式）',
      (await page.$('#btnPrintReport')) !== null)

    // 复制文本报告（走真实剪贴板 API）
    await page.click('#btnCopyReport')
    await page.waitForFunction(function () {
      return document.querySelector('#toast').textContent.indexOf('已复制') > -1
    }, { timeout: 8000 })
    var clip = await page.evaluate(() => navigator.clipboard.readText())
    check('文本报告已写入剪贴板且含标题与正确率',
      clip.indexOf('【班级学情报告】') === 0 && clip.indexOf('65.0%') > -1, clip.slice(0, 60))

    // 下载逐题 CSV
    var dl1 = page.waitForEvent('download', { timeout: 8000 })
    await page.click('#btnCsvQuestions')
    var d1 = await dl1
    var csv1 = fs.readFileSync(await d1.path(), 'utf8').replace(/^\uFEFF/, '')
    check('逐题 CSV 文件名含班级与「逐题」',
      /复核测试班.*逐题\.csv$/.test(d1.suggestedFilename()), d1.suggestedFilename())
    check('逐题 CSV 表头与首行（第2题 100.0% 重讲）',
      csv1.split('\n')[0] === '题号,正确人数,应答人数,错误率,处置,错误学生' &&
      csv1.split('\n')[1].indexOf('2,0,2,100.0%,重讲') === 0, csv1.split('\n').slice(0, 2).join(' | '))

    // 下载成绩 CSV
    var dl2 = page.waitForEvent('download', { timeout: 8000 })
    await page.click('#btnCsvScores')
    var d2 = await dl2
    var csv2 = fs.readFileSync(await d2.path(), 'utf8').replace(/^\uFEFF/, '')
    check('成绩 CSV 含表头与两人成绩（8/10、5/10）',
      csv2.split('\n')[0] === '姓名,得分,满分,正确率,失分题' &&
      csv2.indexOf('8,10,80.0%') > -1 && csv2.indexOf('5,10,50.0%') > -1, csv2.replace(/\n/g, ' | ').slice(0, 160))

    await page.screenshot({ path: FIX + '/ui-report.png', fullPage: true })
    check('报告截图已保存', true)

    // 返回详情
    await page.click('#btnReportBack')
    await page.waitForSelector('#view-task:not(.hidden)', { timeout: 8000 })
    check('从报告返回任务详情', true)

    await page.screenshot({ path: SHOT, fullPage: true })
    check('截图已保存', true)

    // ================= P4-1：设置页（凭据与判分参数） =================
    // 注意：本段会改写服务端 settings.json，末尾必须把端点/模型/Key 恢复成 mock 配置
    check('顶栏出现「设置」入口', (await page.$('#btnSettings')) !== null)
    await page.click('#btnSettings')
    await page.waitForSelector('#view-settings:not(.hidden)', { timeout: 8000 })
    await page.waitForSelector('#setBase', { timeout: 8000 })
    var setBase0 = await page.inputValue('#setBase')
    var setModel0 = await page.inputValue('#setModel')
    var mockPort = (MOCK || 'http://127.0.0.1:8812').split(':').pop()
    check('设置页回显当前端点与模型（来自环境变量）',
      setBase0.indexOf('127.0.0.1:' + mockPort) > -1 && setModel0 === 'mock-model',
      setBase0 + ' | ' + setModel0)
    check('已配置的 Key 只显示状态与掩码（不回显明文）',
      (await page.textContent('#settingsBody')).indexOf('已配置') > -1)

    // 口令状态行：本实例用 E2E_PASSWORD 覆盖默认值 → 属自定义态，只报状态、绝不回显
    var pwdText = await page.textContent('#settingsBody')
    check('口令卡显示「已自定义口令」', pwdText.indexOf('已自定义口令') > -1,
      pwdText.slice(pwdText.indexOf('登录口令'), pwdText.indexOf('登录口令') + 60))
    check('自定义态不渲染默认口令元素', (await page.$('#pwdDefaultValue')) === null)
    check('页面任意位置不含实际口令', (await page.textContent('body')).indexOf(PASSWORD) === -1)

    // 局域网开关：本实例已自定义口令 → 应可正常开关（默认口令下被拦截并指路，由单测静态契约守护）
    await page.waitForSelector('#setLanEnabled', { timeout: 8000 })
    var lanDisabled = await page.evaluate(() => document.querySelector('#setLanEnabled').disabled)
    check('已自定义口令时开关可点击（非 disabled）', lanDisabled === false)
    await page.evaluate(() => document.querySelector('#setLanEnabled').click())
    await page.waitForFunction(function () {
      return document.querySelector('#toast').textContent.indexOf('已开启') > -1
    }, { timeout: 8000 })
    check('开启后提示「重启应用后生效」',
      (await page.textContent('#settingsBody')).indexOf('重启应用后生效') > -1)
    // 关回去，避免影响后续步骤
    await page.waitForFunction(function () {
      var c = document.querySelector('#setLanEnabled')
      return c && c.checked === true
    }, { timeout: 8000 })
    await page.evaluate(() => document.querySelector('#setLanEnabled').click())
    await page.waitForFunction(function () {
      return document.querySelector('#toast').textContent.indexOf('已关闭') > -1
    }, { timeout: 8000 })
    check('可再次关闭并恢复默认状态', true)

    // M5：数据目录可见可复制——老师才知道备份什么
    var dataDirText = (await page.textContent('#dataDirPath')).trim()
    check('设置页显示数据目录', /data$/i.test(dataDirText) && dataDirText.length > 6, dataDirText)
    check('给出备份口径提示', (await page.textContent('#settingsBody')).indexOf('备份') > -1)
    await page.click('#btnCopyDataDir')
    await page.waitForFunction(function () {
      return document.querySelector('#toast').textContent.indexOf('已复制') > -1
    }, { timeout: 8000 })
    var clipPath = await page.evaluate(() => navigator.clipboard.readText())
    check('复制路径写入剪贴板且与展示一致', clipPath.trim() === dataDirText, clipPath + ' vs ' + dataDirText)

    // 改端点/模型/Key/并发 → 保存
    await page.fill('#setBase', 'https://api.example.com/v1')
    await page.fill('#setModel', 'gpt-test')
    await page.fill('#setKey', 'sk-test-key-123456')
    await page.fill('#setConcurrency', '4')
    await page.click('#btnSaveSettings')
    await page.waitForFunction(function () {
      return document.querySelector('#toast').textContent.indexOf('设置已保存') > -1
    }, { timeout: 8000 })
    check('保存提示出现', true)
    var setText = await page.textContent('#settingsBody')
    check('保存后显示 Key 掩码 sk-t…3456', setText.indexOf('sk-t…3456') > -1, setText.slice(0, 120))
    check('页面任何位置都不出现明文 Key',
      (await page.textContent('body')).indexOf('sk-test-key-123456') === -1)
    check('Key 输入框不回填明文', (await page.inputValue('#setKey')) === '')
    check('来源标记变为「设置文件」', setText.indexOf('设置文件') > -1)
    var conc = await page.evaluate(() => window.APP_CONFIG.grading.concurrency)
    check('判分并发即时生效（APP_CONFIG=4）', conc === 4, String(conc))

    // 非法端点必须被拦下
    await page.fill('#setBase', 'ftp://bad')
    await page.click('#btnSaveSettings')
    await page.waitForFunction(function () {
      return document.querySelector('#setErrors').textContent.indexOf('LLM 端点') > -1
    }, { timeout: 8000 })
    // 客户端校验失败时表单保留用户输入（不丢输入），是否落库要看服务端
    var persistedBase = await page.evaluate(async () => {
      const r = await fetch('/api/settings', { credentials: 'include' })
      const j = await r.json()
      return j.llm.base
    })
    check('非法端点被拦下且未落库（服务端仍是原值）',
      persistedBase === 'https://api.example.com/v1', persistedBase)

    // 恢复 mock 配置（否则后续判分会打到假端点）
    await page.fill('#setBase', setBase0)
    await page.fill('#setModel', setModel0)
    await page.fill('#setKey', 'sk-mock-key-000')
    await page.fill('#setConcurrency', '3')
    await page.click('#btnSaveSettings')
    await page.waitForFunction(function () {
      return document.querySelector('#toast').textContent.indexOf('设置已保存') > -1
    }, { timeout: 8000 })
    check('已恢复为 mock 端点', (await page.inputValue('#setBase')) === setBase0)

    // 清除 Key
    await page.check('#setClearKey')
    await page.click('#btnSaveSettings')
    await page.waitForFunction(function () {
      return document.querySelector('#settingsBody').textContent.indexOf('未配置') > -1
    }, { timeout: 8000 })
    check('勾选后清除已保存的 Key', true)
    await page.screenshot({ path: FIX + '/v-settings.png', fullPage: true })

    check('全程无页面 JS 错误与失败请求（favicon/publicConfig 除外）',
      jsErrors.length === 0 && badResponses.length === 0,
      (jsErrors.slice(0, 2).join(' | ') + ' ' + badResponses.slice(0, 3).join(' | ')).slice(0, 300))

    console.log('\n========================================')
    console.log('通过 ' + passed + ' / ' + (passed + failed) + (failed ? '，失败 ' + failed + '：' + failures.join('；') : '，全部通过'))
    console.log('截图: ' + SHOT)
    process.exitCode = failed ? 1 : 0
  } catch (e) {
    console.log('UI 测试异常: ' + (e && e.message))
    try {
      const dbg = await page.evaluate(() => ({
        toast: (document.querySelector('#toast') || {}).textContent,
        taskStatus: (document.querySelector('#taskStatus') || {}).textContent,
        gate: (document.querySelector('#gateResult') || {}).textContent,
        views: Array.from(document.querySelectorAll('main > section'))
          .map((s) => s.id + ':' + (s.classList.contains('hidden') ? 'hidden' : 'visible')).join(','),
      }))
      console.log('诊断: ' + JSON.stringify(dbg))
      console.log('JS 错误: ' + (jsErrors.join(' | ') || '(none)'))
      await page.screenshot({ path: FIX + '/ui-error.png', fullPage: true })
      console.log('错误截图: ' + FIX + '/ui-error.png')
    } catch (e2) { /* ignore */ }
    process.exitCode = 1
  } finally {
    await browser.close()
  }
})()
