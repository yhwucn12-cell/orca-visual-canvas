import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import {
  projectLogs,
  roots,
  nonce,
  key,
  norm,
  ompDir,
  matches,
  Feed,
  Journal,
  visual,
  localFile,
  workspaceBridge,
  listen,
  endpoint,
  resumePlan,
  launchResume,
  script,
} from '../canvas-core.mjs'
async function selftest() {
  const uuid = '12345678-abcd-4abc-9abc-123456789abc'
  const dirName = "C:\\Work\\O'Brien (QA)"
  for (const [kind, flag] of Object.entries({
    pi: '--session',
    omp: '--resume',
    codex: 'resume',
    agy: '--conversation',
    codebuddy: '--resume',
    claude: '--resume',
  })) {
    const file = path.join(
      dirName,
      kind === 'agy'
        ? uuid + '/.system_generated/logs/transcript_full.jsonl'
        : (kind === 'codex' ? 'rollout-2026-01-01-' : '') + uuid + '.jsonl',
    )
    const { command } = resumePlan({ kind, file }, dirName)
    assert.ok(
      command.includes("O''Brien") && command.includes(kind + ' ' + flag + ' ') && command.includes(uuid),
    )
  }
  assert.throws(() => resumePlan({ kind: 'omp', file: 'C:\\file.jsonl' }, dirName + '\n'))
  assert.throws(() => resumePlan({ kind: 'codex', file: 'bad.jsonl' }, dirName))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-qa-'))
  const d = { ...roots(home), scratch: path.join(home, 'scratch') },
    cwd = path.join(process.cwd(), '项目 A_1.0')
  assert.ok(ompDir(d, cwd).endsWith('-项目 A_1.0--'))
  const dir = ompDir(d, cwd),
    file = path.join(dir, 'a.jsonl'),
    ag = path.join(d.agy, 'brain/test/.system_generated/logs')
  const line = (o) => JSON.stringify(o) + '\r\n'
  const msg = (id, parentId, text) => ({
    id,
    parentId,
    type: 'message',
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  })
  let feed, server
  try {
    for (const p of [dir, ag, d.scratch]) fs.mkdirSync(p, { recursive: true })
    for (const kind of projectLogs) {
      const folder = path.join(d[kind], kind === 'codex' ? '2026/12/13' : 'project')
      fs.mkdirSync(folder, { recursive: true })
      const sample = path.join(folder, 'sample.jsonl')
      const output = {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: '式 1：测试\n$$x$$' }],
      }
      const records = {
        pi: [{ type: 'session', cwd }, msg('1', null, '式 1：测试\n$$x$$')],
        codex: [
          { type: 'session_meta', payload: { cwd } },
          { type: 'event_msg', payload: output },
          { type: 'response_item', payload: { ...output, phase: 'commentary' } },
          { type: 'response_item', payload: output },
        ],
        codebuddy: [{ type: 'session-meta' }, { ...output, cwd, id: '1' }, { ...output, cwd, id: '1' }],
        claude: [
          { type: 'user', uuid: 'u', cwd },
          { type: 'assistant', uuid: 'a', parentUuid: 'u', message: output },
          { type: 'assistant', uuid: 's', isSidechain: true, message: output },
        ],
      }
      fs.writeFileSync(sample, records[kind].map(line).join(''))
      assert.equal(matches(sample, path.dirname(cwd), kind), false)
      const events = []
      const probe = new Feed(d, cwd, key(sample.toLowerCase()), (type, data) => events.push({ type, data }))
      try {
        assert.deepEqual(
          events.find((e) => e.type === 'snapshot').data.messages.map((m) => m.text),
          ['式 1：测试\n$$x$$'],
        )
      } finally {
        probe.close()
      }
      if (kind === 'codex') {
        const preferred = path.join(folder, 'rollout-' + uuid + '.jsonl')
        fs.copyFileSync(sample, preferred)
        fs.utimesSync(preferred, new Date(0), new Date(0))
        const auto = new Feed(d, cwd, 'auto', () => {}, uuid)
        try {
          assert.equal(auto.id, key(preferred.toLowerCase()))
          auto.thread = null
          auto.refresh()
          assert.notEqual(auto.id, key(preferred.toLowerCase()))
        } finally {
          auto.close()
        }
      }
    }
    console.log('PASS: Pi / Claude Code / CodeBuddy / Codex selection, cwd and assistant text')
    fs.writeFileSync(
      file,
      [{ type: 'title' }, { type: 'session', cwd }, msg('a', null, 'A'), msg('b', 'a', 'B')]
        .map(line)
        .join(''),
    )
    const steps = new Journal(file, 'omp')
    const tool = msg('tool', 'user', '.')
    tool.message.content.push({ type: 'toolCall' })
    const user = msg('user', null, 'question')
    user.message.role = 'user'
    for (const record of [
      user,
      tool,
      msg('blank', 'tool', '   '),
      msg('answer', 'blank', 'OK'),
      msg('dot', 'answer', '.'),
    ])
      steps.add(record)
    assert.deepEqual(steps.messages(), [
      { id: 'answer', text: 'OK', question: 'question' },
      { id: 'dot', text: '.' },
    ])
    const log = new Journal(file, 'omp')
    log.read()
    assert.deepEqual(
      log.messages().map((m) => m.text),
      ['A', 'B'],
    )
    const bytes = Buffer.from(line(msg('c', 'a', '中文'))),
      cut = bytes.indexOf('中') + 1
    fs.appendFileSync(file, bytes.subarray(0, cut))
    log.read()
    assert.equal(log.messages()[1].text, 'B')
    fs.appendFileSync(file, bytes.subarray(cut))
    log.read()
    assert.deepEqual(
      log.messages().map((m) => m.text),
      ['A', '中文'],
    )
    fs.writeFileSync(file, 'bad\n' + line({ type: 'session', cwd }) + line(msg('x', null, 'X')))
    log.read()
    assert.equal(log.bad, 1)
    assert.deepEqual(log.messages(), [{ id: 'x', text: 'X' }])
    fs.writeFileSync(
      path.join(d.agy, 'history.jsonl'),
      line({ workspace: cwd, conversationId: 'test', timestamp: Date.now() }),
    )
    const af = path.join(ag, 'transcript_full.jsonl')
    fs.writeFileSync(
      af,
      [
        [10, 'old'],
        [2, 'two'],
        [10, 'new'],
      ]
        .map(([step_index, content]) => line({ type: 'PLANNER_RESPONSE', step_index, content }))
        .join(''),
    )
    const events = []
    feed = new Feed(d, cwd, key(af.toLowerCase()), (t, v) => events.push([t, v]))
    assert.deepEqual(
      events.find((e) => e[0] === 'snapshot')[1].messages.map((m) => m.text),
      ['two', 'new'],
    )
    fs.appendFileSync(af, line({ type: 'PLANNER_RESPONSE', step_index: 11, content: 'next' }))
    fs.appendFileSync(file, line(msg('y', 'x', 'Y')))
    for (let i = 0; i < 25 && !events.some((e) => e[0] === 'patch'); i++) await delay(80)
    assert.equal(events.find((e) => e[0] === 'patch')[1].upserts[0].text, 'next')
    assert.equal(feed.id, key(af.toLowerCase()))
    const v = path.join(d.scratch, 'ok.html')
    fs.writeFileSync(v, 'a'.repeat(524288))
    assert.equal(visual(d.scratch, 'ok.html').length, 524288)
    fs.appendFileSync(v, 'b')
    for (const n of ['ok.html', '../ok.html', 'nul.html', 'com1.html', 'x:y.html', 'a\\b.html'])
      assert.throws(() => visual(d.scratch, n))
    fs.writeFileSync(v, '<b>hi</b>')
    fs.mkdirSync(d.base, { recursive: true })
    const calls = []
    const live = await listen(d, async (plan) => calls.push(plan))
    server = live.server
    const url = endpoint(live.data, '/visual') + '&file=ok.html'
    assert.equal((await fetch(url.replace(live.data.token, 'x'))).status, 403)
    assert.equal((await fetch(url, { headers: { Origin: 'https://example.org' } })).status, 403)
    assert.equal((await (await fetch(url)).json()).html, '<b>hi</b>')
    const r = await fetch(endpoint(live.data, '/events') + '&cwd=' + encodeURIComponent(cwd))
    const reader = r.body.getReader()
    let text = ''
    while (!text.includes('event: snapshot')) text += new TextDecoder().decode((await reader.read()).value)
    await reader.cancel()
    const sample = path.join(dir, 'resume.jsonl')
    fs.writeFileSync(sample, line({ type: 'session', cwd: home }) + line(msg('answer', null, 'test')))
    const id = key(sample.toLowerCase())
    const lib = endpoint(live.data, '/library')
    const post = (data, extra = {}) =>
      fetch(lib, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: new URL(lib).origin, ...extra },
        body: JSON.stringify({ id, ...data }),
      })
    const plan = await (await post({ action: 'plan' })).json()
    const request = { action: 'resume', expected: plan.command }
    const headers = { 'X-Orca-Resume': '1' }
    assert.equal((await post(request)).status, 403)
    assert.equal((await post({ ...request, expected: 'untrusted' }, headers)).status, 409)
    assert.equal((await post(request, headers)).status, 200)
    assert.deepEqual(calls, [plan])
    await post({ action: 'prefs', data: { tags: '科研，Test', offset: 20, scroll: 120 } })
    const saved = await (await post({ action: 'prefs', data: { liveScroll: 24 } })).json()
    assert.equal(saved.scroll, 120)
    assert.equal(saved.offset, 20)
    for (let n = 0; n < 100; n++) {
      if (!(await (await post({ q: 'tag:test' })).json()).indexing) break
      await delay(20)
    }
    assert.equal((await (await post({ q: 'tag:test' })).json()).count, 1)
    assert.equal((await (await post({ q: 'tag:tes' })).json()).count, 0)
    const sampleFile = path.join(home, 'report.md')
    fs.writeFileSync(sampleFile, 'report')
    const work = { action: 'workspace', op: 'preview', name: 'report.md' }
    assert.equal((await post(work)).status, 403)
    const workspaceHeaders = { 'X-Canvas-Action': 'workspace' }
    assert.deepEqual((await (await post(work, workspaceHeaders)).json()).lines, ['report'])
    assert.notEqual((await post({ ...work, name: '../outside' }, workspaceHeaders)).status, 200)
    assert.throws(() => localFile(home, script))
    const nativeCalls = [],
      settings = {}
    let instance = 'test'
    const bridge = workspaceBridge(
      {
        request: async (q) =>
          q.action === 'context'
            ? { cwd: home, kind: 'codex', thread: 'sender' }
            : Object.assign(settings, q.data),
      },
      d,
      async (...args) => {
        nativeCalls.push(args)
        return {
          worktrees: [{ path: home, id: 'project' }],
          ports: [{ port: 3000 }],
          agents: [{ paneKey: 't:p', worktreeId: 'project', agent: 'codex', state: 'working' }],
          terminals: [
            {
              handle: 'test',
              incarnationId: instance,
              tabId: 't',
              leafId: 'p',
              connected: true,
              worktreePath: home,
              worktreeId: 'project',
            },
          ],
        }
      },
    )
    const check = (op, extra = {}) => bridge.request({ op, id, ...extra })
    await Promise.all([check('project'), check('project')])
    assert.equal(nativeCalls.length, 1)
    await check('open', { name: 'report.md', line: 8, column: 3 })
    assert.deepEqual(nativeCalls.at(-1), [
      'file',
      'open',
      sampleFile,
      '--worktree',
      'id:project',
      '--focus',
      '--line',
      '8',
      '--column',
      '3',
    ])
    await check('diff', { name: 'report.md', staged: true })
    assert.ok(nativeCalls.at(-1).includes('--staged'))
    await assert.rejects(check('share', { name: 'report.md' }))
    await assert.rejects(check('send', { text: 'no destination' }))
    assert.equal((await check('ports')).items[0].port, 3000)
    const term = (await check('activities')).items[0].terminal
    assert.equal((await check('terminals')).exact, null)
    await check('bind', term)
    assert.equal((await check('terminals')).linked.handle, 'test')
    bridge.remember(home, new URLSearchParams({ terminal: 'test', pane: 't:p', thread: 'sender' }))
    assert.equal((await check('terminals')).exact.handle, 'test')
    instance = 'changed'
    await assert.rejects(check('switch', term))
    await post({ action: 'clear' })
    for (let n = 0; n < 100; n++) {
      if (!(await (await post({ q: 'type:math', id: '' })).json()).indexing) break
      await delay(20)
    }
    const light = await (await post({ q: 'type:math', id: '' })).json()
    assert.equal(light.full, false)
    assert.ok(light.count > 0)
    console.log(
      'PASS: workspace cache / local file boundaries / mocked file, terminal, port actions / lightweight index',
    )
    console.log(
      'PASS: tags / separate reading positions / six resume commands / request validation / mock launch',
    )
    console.log(
      'PASS: OMP branch / UTF-8 / truncation, AGY ordering / live watch / lock, scratch limits, HTTP auth, SSE',
    )
  } finally {
    feed?.close()
    server?.closeAllConnections()
    server?.close()
    await delay(150)
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

await selftest()
