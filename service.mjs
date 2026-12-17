import { skills, skillList, detected } from './agents.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { roots, listen, nonce, launchResume } from './canvas-core.mjs'

const vendor = fileURLToPath(new URL('./vendor/', import.meta.url))
const types = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}
export async function serve({
  home = os.homedir(),
  checkHost,
  heartbeat = 120000,
  idle = 60000,
  onStop = () => {},
  native,
  exe,
  launch,
} = {}) {
  const d = roots(home)
  fs.mkdirSync(d.base, { recursive: true, mode: 0o700 })
  fs.mkdirSync(d.scratch, { recursive: true })
  const views = new Map()
  let timer,
    pulse,
    stopped = false,
    probing = false
  function activity(count) {
    clearTimeout(timer)
    if (!count || stopped) {
      clearInterval(pulse)
      pulse = null
      if (!stopped) timer = setTimeout(shutdown, idle)
    } else if (!pulse && checkHost) {
      pulse = setInterval(async () => {
        if (probing || stopped) return
        probing = true
        try {
          await checkHost()
          for (const v of views.values()) if (v.res && !v.res.destroyed) v.res.write(': active\n\n')
        } catch {
        } finally {
          probing = false
        }
      }, heartbeat)
      pulse.unref()
    }
  }
  function byToken(token) {
    return token && [...views.values()].find((v) => v.secret === token)
  }
  function route({ u, req, res, json, fail, page }) {
    const name = u.pathname
    if (name.startsWith('/vendor/')) {
      const type = types[path.extname(name)]
      if (req.method !== 'GET' || !type || !/^[a-zA-Z0-9_./@-]+$/.test(name) || name.includes('..')) {
        fail(404)
        return true
      }
      const file = path.join(vendor, name.slice(8))
      if (!fs.existsSync(file)) {
        fail(404)
        return true
      }
      res.setHeader('Content-Type', type)
      fs.createReadStream(file)
        .on('error', () => res.destroy())
        .pipe(res)
      return true
    }
    if (name === '/agents') {
      if (
        req.method !== 'POST' ||
        req.headers.origin !== u.origin ||
        req.headers['x-canvas-action'] !== 'agents' ||
        !byToken(u.searchParams.get('token'))
      ) {
        fail(403)
        return true
      }
      const op = u.searchParams.get('op')
      if (op === 'install' || op === 'remove') skills(home, u.searchParams.get('agent'), op)
      const flag = path.join(home,'.orca-visual-canvas','welcome-v3')
      if (op === 'dismiss') {
        fs.mkdirSync(path.dirname(flag),{recursive:true})
        try { fs.writeFileSync(flag,'1',{flag:'wx'}) } catch(e) { if(e.code!=='EEXIST') throw e }
      }
      json({rows:skillList(home), detected:detected(home), welcome:!fs.existsSync(flag)})
      return true
    }
    const v = views.get(name)
    if (!v) return false
    if (req.method === 'GET') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(fs.readFileSync(page))
      return true
    }
    const ticket = req.headers['x-canvas-ticket']
    if (
      req.method !== 'POST' ||
      req.headers.origin !== u.origin ||
      !ticket ||
      !((v.ticket === ticket && v.expires > Date.now()) || v.reload === ticket)
    ) {
      fail(403)
      return true
    }
    v.res?.end()
    v.ticket = null
    v.secret = nonce()
    v.reload = nonce()
    json({ token: v.secret, reload: v.reload, cwd: v.cwd, global: v.slot === 'floating' ? '1' : '0' })
    return true
  }
  const core = await listen(d, launch || ((plan) => launchResume(plan, exe)), {
    native,
    activity,
    route,
    authorize(token, u) {
      const v = byToken(token)
      return Boolean(v && ['/events', '/library', '/visual', '/appearance', '/health'].includes(u.pathname))
    },
    connected(token, res) {
      const v = byToken(token)
      if (!v) return
      v.res?.end()
      v.res = res
      res.on('close', () => {
        if (v.res === res) v.res = null
      })
    },
  })
  function shutdown() {
    if (stopped) return
    stopped = true
    activity(0)
    for (const v of views.values()) v.res?.end()
    views.clear()
    core.server.closeAllConnections()
    core.server.close()
    core.catalog.stop()
    onStop()
  }
  function create(cwd, slot) {
    if (stopped) throw Error('STOPPED')
    const v = { slot, cwd, path: '/view/' + nonce(), ticket: nonce(), expires: Date.now() + 30000 }
    views.set(v.path, v)
    if (!core.viewers.size) activity(0)
    return v
  }
  function suggest(v, hint = {}) {
    if (v.slot !== 'floating') return
    const q = new URLSearchParams()
    for (const k of ['terminal', 'pane', 'thread']) if (typeof hint[k] === 'string') q.set(k, hint[k])
    core.activateTarget(v.cwd, q)
  }
  function reset(v, cwd) {
    v.cwd = cwd
    suggest(v)
  }
  return {
    origin: 'http://127.0.0.1:' + core.data.port,
    views,
    shutdown,
    create,
    reset,
    suggest,
    checkLibrary: () => core.catalog.request({ action: 'indexState' }),
  }
}
