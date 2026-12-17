const { chromium } = require('playwright-core'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  assert = require('node:assert/strict')
const root = process.env.VC_TEST_ROOT || path.resolve(__dirname, '..')
const load = (name) => import(require('node:url').pathToFileURL(path.join(root, name)))
;(async () => {
  const { serve } = await load('service.mjs')
  const { roots, ompDir } = await load('canvas-core.mjs')
  const home = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'vc-shared-')),
    cwd = path.join(home, 'Demo')
  const dirs = roots(home),
    logs = ompDir(dirs, cwd)
  fs.mkdirSync(cwd)
  fs.mkdirSync(logs, { recursive: true })
  const line = (r) => JSON.stringify(r) + '\n'
  const msg = (id, parentId, text) =>
    line({
      type: 'message',
      id,
      parentId,
      message: { role: 'assistant', content: [{ type: 'text', text }] },
    })
  const file = path.join(logs, 'test.jsonl')
  const text =
    '## From observations to a forecast\n\nFit a line to the observations by minimizing the mean squared error.\n\n**01 · Training objective**\n$$\\mathcal L(w,b)=\\frac{1}{n}\\sum_{i=1}^{n}(y_i-wx_i-b)^2$$\n\n**02 · Evaluation workflow**\n~~~mermaid\ngraph LR\n A[Observations]-->B[Training set]-->C[Linear fit]-->D[Validation]\n A-->E[Test set]-->D\n~~~\n\n**03 · Model comparison**\n\nModel | MAE | RMSE\n---|---|---\nBaseline | 2.14 | 2.81\nLinear | 0.87 | 1.09\n\nInteractive example\n::orca-visual{file="demo.html" title="Demo"}'.replaceAll(
      '~~~',
      String.fromCharCode(96).repeat(3),
    )
  fs.writeFileSync(file, line({ type: 'session', cwd }) + msg('a', null, text))
  let calls = 0
  const server = await serve({
    home,
    native: async () => {
      throw Error('unexpected cli')
    },
    heartbeat: 150,
    checkHost: async () => {
      calls++
    },
  })
  fs.writeFileSync(
    path.join(dirs.scratch, 'demo.html'),
    '<button onclick="this.textContent=42">Start</button>',
  )
  const v = server.create(cwd, 'floating')
  server.suggest(v)
  let browser, p
  const issues = []
  try {
    browser = await chromium.launch({ channel: 'chrome' })
    p = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    p.setDefaultTimeout(8500)
    p.on('pageerror', (e) => {
      issues.push(e.message)
      console.log(e.message.slice(0, 150))
    })
    p.on('response', (r) => {
      if (r.status() >= 400) console.log(r.status(), new URL(r.url()).pathname.slice(0, 45))
    })
    await p.route('**/*', (route) => {
      if (new URL(route.request().url()).origin !== server.origin) {
        issues.push('unexpected network')
        return route.abort()
      }
      return route.continue()
    })
    await p.goto(server.origin + v.path + '#' + v.ticket, { waitUntil: 'domcontentloaded' })
    await p.waitForSelector('#cards .katex')
    await p.waitForSelector('#cards svg')
    await p.waitForSelector('#cards table')
    assert.equal(new URL(p.url()).hash, '')
    assert(calls > 0)
    await p.click('#enableDetected')
    await p.waitForFunction(()=>document.querySelector('#enableDetected').hidden)
    assert(fs.existsSync(path.join(home,'.omp/agent/skills/orca-visual/SKILL.md')))
    const dismissed=p.waitForResponse(r=>r.url().includes('op=dismiss'))
    await p.click('#closeAgents')
    assert((await dismissed).ok())
    await p.evaluate(()=>document.fonts.ready)
    if(process.env.VC_SCREEN) await p.screenshot({path:process.env.VC_SCREEN})
    await p.click('#history')
    await p.waitForSelector('#rail')
    await p.click('#closeRail')
    await p.reload({ waitUntil: 'domcontentloaded' })
    await p.waitForSelector('#cards .katex')
    assert(!await p.isVisible('#agentDialog'))
    await p.locator('#cards iframe').first().waitFor()
    await p.locator('#cards .visual button[data-action="enable-interaction"]').first().click()
    const guest = p.frameLocator('#cards iframe').first().locator('button')
    await guest.click()
    assert.equal(await guest.textContent(), '42')
    await p.evaluate(()=>scrollTo(0,0))
    fs.appendFileSync(file, msg('b', 'a', 'Fresh answer\n\n式 1：Fresh\n$$y^3$$'))
    await p.waitForFunction(()=>!document.querySelector('#more').hidden||document.querySelector('#cards').innerText.includes('Fresh'))
    if(await p.isVisible('#more'))await p.click('#more')
    await p.waitForFunction(() => document.querySelector('#cards').innerText.includes('Fresh'))
    await p.setViewportSize({ width: 390, height: 680 })
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.deepEqual(issues, [])
    assert(fs.existsSync(path.join(dirs.base, 'library.sqlite')))
    console.log(
      'PASS: relocated plugin, no network, SQLite, KaTeX, Mermaid, table, reload, live, mobile, heartbeat',
    )
  } catch (e) {
    console.log(
      (
        await p
          ?.locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      )?.slice(-230),
    )
    throw e
  } finally {
    await browser?.close()
    server.shutdown()
    await new Promise((r) => setTimeout(r, 300))
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
})().catch((e) => {
  console.error(e.message.slice(0, 310))
  process.exitCode = 1
})
