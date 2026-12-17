import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import { randomBytes, createHash } from 'node:crypto'
const roots = {
  codex: '.codex',
  omp: '.omp/agent',
  pi: '.pi/agent',
  claude: '.claude',
  codebuddy: '.codebuddy',
  agy: '.gemini/antigravity-cli',
}
const sha = (s) => createHash('sha256').update(s).digest('hex')
const base = (home) => path.join(home, '.orca-visual-canvas')
export function skills(home, agent, op) {
  if (!Object.hasOwn(roots, agent)) throw Error('AGENT')
  const file = path.join(home, roots[agent], 'skills/orca-visual/SKILL.md')
  const receipt = path.join(base(home), 'managed-' + agent + '.sha256')
  const dir = path.dirname(file)
  const real = (p) => fs.realpathSync.native(p).toLowerCase() === p.toLowerCase()
  const plain =
    fs.existsSync(file) && real(file) && fs.lstatSync(file).isFile() && fs.statSync(file).nlink === 1
  const owned =
    plain &&
    fs.existsSync(receipt) &&
    real(receipt) &&
    fs.readFileSync(receipt, 'utf8') === sha(fs.readFileSync(file))
  if (op === 'install') {
    if (fs.existsSync(file)) throw Error('EXISTS')
    for (const target of [dir, base(home)]) {
      let parent = target
      while (!fs.existsSync(parent)) {
        if (path.dirname(parent) === parent) throw Error('LINK')
        parent = path.dirname(parent)
      }
      if (!real(parent)) throw Error('LINK')
    }
    fs.mkdirSync(dir, { recursive: true })
    fs.mkdirSync(base(home), { recursive: true })
    if (!real(dir) || !real(base(home))) throw Error('LINK')
    const data = fs
      .readFileSync(new URL('./SKILL.md', import.meta.url), 'utf8')
      .replaceAll('__AGENT__', agent)
    fs.writeFileSync(file, data, { flag: 'wx' })
    try {
      const tmp = receipt + '.' + randomBytes(8).toString('hex')
      fs.writeFileSync(tmp, sha(data), { flag: 'wx' })
      fs.renameSync(tmp, receipt)
    } catch (e) {
      if (sha(fs.readFileSync(file)) === sha(data)) fs.unlinkSync(file)
      throw e
    }
    return 'managed'
  }
  if (op === 'remove') {
    if (!owned) throw Error('NOT_MANAGED')
    fs.unlinkSync(file)
    fs.unlinkSync(receipt)
    return 'missing'
  }
  return owned ? 'managed' : fs.existsSync(file) ? 'existing' : 'missing'
}
export function detected(home) {
  return Object.keys(roots).filter(id => fs.existsSync(path.join(home, roots[id])))
}
export function skillList(home) {
  return Object.fromEntries(Object.keys(roots).map((a) => [a, skills(home, a)]))
}
export async function gateway(ensure, home = os.homedir()) {
  const secret = randomBytes(32).toString('hex')
  const server = http.createServer(async (req, res) => {
    const deny = () => {
      res.writeHead(403)
      res.end()
    }
    if (
      req.method !== 'POST' ||
      req.url !== '/ensure' ||
      req.headers.host !== '127.0.0.1:' + server.address().port ||
      req.headers.origin ||
      req.headers.authorization !== 'Bearer ' + secret
    )
      return deny()
    try {
      let data = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        data += chunk
        if (data.length > 8192) return deny()
      }
      const input = JSON.parse(data)
      if (!input?.workspaceId || !input.cwd || !(input.terminal || input.pane)) return deny()
      const result = await ensure(input)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: ['REUSED', 'SPLIT', 'FLOATING'].includes(result), result }))
    } catch {
      deny()
    }
  })
  server.requestTimeout = 10000
  await new Promise((ok, no) => server.once('error', no).listen(0, '127.0.0.1', ok))
  const file = path.join(base(home), 'plugin.json')
  try {
    fs.mkdirSync(base(home), { recursive: true, mode: 0o700 })
    if (fs.realpathSync.native(base(home)).toLowerCase() !== base(home).toLowerCase())
      throw Error('UNSAFE_PATH')
    const tmp = file + '.' + randomBytes(8).toString('hex')
    fs.writeFileSync(tmp, JSON.stringify({ port: server.address().port, secret }), {
      mode: 0o600,
      flag: 'wx',
    })
    fs.renameSync(tmp, file)
  } catch (e) {
    server.close()
    throw e
  }
  return () => {
    server.closeAllConnections()
    server.close()
    try {
      if (JSON.parse(fs.readFileSync(file)).secret === secret) fs.unlinkSync(file)
    } catch {}
  }
}
