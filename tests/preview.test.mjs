import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { packageRoot, loadPackage } from './test-path.mjs'
const { serve } = await loadPackage('service.mjs')
const { gateway, skills } = await loadPackage('agents.mjs')
function temporary(t) {
  const home = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'canvas-v2-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 4 }))
  return home
}
test('package ships the complete reader and core, with no standalone launcher', () => {
  for (const f of ['canvas.html', 'canvas-core.mjs']) {
    assert.equal(
      fs.readFileSync(path.join(packageRoot, f), 'utf8').replaceAll('\r', ''),
      fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8').replaceAll('\r', ''),
    )
  }
  for (const f of [
    'orca-canvas.mjs',
    'public',
    'reader.js',
    'library.mjs',
    'sources.mjs',
    'journal.mjs',
    'service.json',
  ])
    assert(!fs.existsSync(path.join(packageRoot, f)))
})
test('one-time view ticket, refresh rotation, origin, SQLite and idle cleanup', async (t) => {
  const home = temporary(t)
  let beats = 0,
    stopped = false
  const server = await serve({
    home,
    idle: 300,
    heartbeat: 25,
    checkHost: async () => {
      beats++
    },
    onStop: () => (stopped = true),
  })
  t.after(server.shutdown)
  const v = server.create(home, 'floating'),
    url = server.origin + v.path
  const enter = (ticket, origin = server.origin) =>
    fetch(url, { method: 'POST', headers: { 'x-canvas-ticket': ticket, origin } })
  const ticket = v.ticket
  assert.equal((await enter(ticket, 'https://invalid.example')).status, 403)
  const { token, reload } = await (await enter(ticket)).json()
  assert.equal((await enter(ticket)).status, 403)
  const api = (route, secret = token) => server.origin + '/' + route + '?token=' + secret
  const stream = await fetch(api('events') + '&cwd=' + encodeURIComponent(home) + '&source=history')
  assert.equal(stream.status, 200)
  assert.equal((await fetch(api('agents'))).status, 403)
  await delay(100)
  assert(beats > 0)
  assert.equal(typeof (await server.checkLibrary()).full, 'boolean')
  const auth = await (await enter(reload)).json()
  assert.equal((await fetch(api('health'))).status, 403)
  assert.equal((await fetch(api('health', auth.token))).status, 200)
  await stream.body.cancel()
  await delay(420)
  assert(stopped)
})
test('six clients, existing content and changed files are preserved', (t) => {
  const home = temporary(t)
  for (const name of ['codex', 'pi', 'omp', 'claude', 'agy', 'codebuddy']) {
    assert.equal(skills(home, name, 'list'), 'missing')
    assert.equal(skills(home, name, 'install'), 'managed')
    assert.throws(() => skills(home, name, 'install'))
    assert.equal(skills(home, name, 'remove'), 'missing')
  }
  skills(home, 'codex', 'install')
  const file = path.join(home, '.codex/skills/orca-visual/SKILL.md')
  fs.appendFileSync(file, 'custom')
  assert.equal(skills(home, 'codex', 'list'), 'existing')
  assert.throws(() => skills(home, 'codex', 'remove'))
  assert.throws(() => skills(home, '../bad', 'install'))
})
test('agent bridge validates credentials and cleans up', async (t) => {
  const home = temporary(t)
  const stop = await gateway(async (data) => (data.cwd === home ? 'FLOATING' : 'CONTEXT_CHANGED'), home)
  t.after(stop)
  const file = path.join(home, '.orca-visual-canvas/plugin.json')
  const { port, secret } = JSON.parse(fs.readFileSync(file))
  const send = (auth) =>
    fetch('http://127.0.0.1:' + port + '/ensure', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + auth },
      body: JSON.stringify({ cwd: home, workspaceId: 'mock', pane: 'local' }),
    })
  assert.equal((await send('bad')).status, 403)
  assert((await (await send(secret)).json()).ok)
  stop()
  assert(!fs.existsSync(file))
})
test('a redirected skill directory cannot write outside the profile', t => {
  const home = temporary(t)
  const target = temporary(t)
  fs.symlinkSync(target, path.join(home,'.codex'), 'junction')
  assert.throws(() => skills(home, 'codex','install'), /LINK/)
  assert.deepEqual(fs.readdirSync(target), [])
})
