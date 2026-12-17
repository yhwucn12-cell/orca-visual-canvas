import { Worker, parentPort, workerData } from 'node:worker_threads'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import { randomBytes, createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
const floating = 'id:global-floating-terminal'

const script = fileURLToPath(import.meta.url),
  page = new URL('./canvas.html', import.meta.url)
const nonce = () => randomBytes(24).toString('hex')
const key = (s) => createHash('sha256').update(s).digest('hex').slice(0, 20)
const norm = (p) =>
  path
    .resolve(p)
    .replace(/[\\/]+$/, '')
    .toLowerCase()
const stat = (p) => {
  try {
    return fs.statSync(p)
  } catch {}
}
function roots(home) {
  const base = path.join(home, '.orca-terminal-visuals')
  return {
    base,
    omp: path.join(home, '.omp/agent/sessions'),
    pi: path.join(home, '.pi/agent/sessions'),
    claude: path.join(home, '.claude/projects'),
    codebuddy: path.join(home, '.codebuddy/projects'),
    codex: path.join(home, '.codex/sessions'),
    agy: path.join(home, '.gemini/antigravity-cli'),
    scratch: path.resolve(process.env.ORCA_TERMINAL_VISUALS_DIR || path.join(base, 'scratch')),
  }
}
const ompDir = (d, cwd) => path.join(d.omp, '--' + cwd.replace(/[:\\/]/g, '-') + '--')
function visual(dir, name) {
  if (
    !/^[^<>:"/\\|?*\x00-\x1f]+\.html$/i.test(name) ||
    name.includes('..') ||
    /^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])\s*\./i.test(name)
  )
    throw Error()
  const p = path.join(dir, name),
    info = fs.lstatSync(p)
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    norm(path.dirname(fs.realpathSync(p))) !== norm(fs.realpathSync(dir))
  )
    throw Error()
  const fd = fs.openSync(p, 'r')
  try {
    const f = fs.fstatSync(fd),
      limit = 512 * 1024
    if (f.ino !== info.ino || f.dev !== info.dev || f.size > limit) throw Error()
    const buf = Buffer.alloc(limit + 1)
    let n = 0,
      k
    while (n <= limit && (k = fs.readSync(fd, buf, n, buf.length - n)) > 0) n += k
    if (n > limit) throw Error()
    return buf.toString('utf8', 0, n)
  } finally {
    fs.closeSync(fd)
  }
}

const projectLogs = ['pi', 'claude', 'codebuddy', 'codex']
function recordDirectory(kind, row) {
  if (kind === 'codex') {
    if (row.type !== 'session_meta' || row.payload?.source?.subagent) return
    return row.payload?.cwd
  }
  if (kind === 'claude' || kind === 'codebuddy') return row.cwd
  if (row.type === 'session') return row.cwd
}

function assistantText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(
      (part) => ['text', 'output_text', 'input_text'].includes(part?.type) && typeof part.text === 'string',
    )
    .map((part) => part.text)
    .join('')
}

// Keep byte offsets, never decode a split UTF-8 sequence before the newline.
function question(content) {
  const value = assistantText(content)
    .replace(
      /<(environment_context|permissions instructions|instructions|system-reminder)>[\s\S]*?<\/\1>/gi,
      '',
    )
    .trim()
  if (
    /^(?:# AGENTS\.md instructions|<[^>]*(?:context|instructions|command-name|local-command|skill|reminder)|Your previous session|You are (?:Codex|an AI)|This session is being continued)/i.test(
      value,
    )
  )
    return ''
  return value
}

class Journal {
  constructor(file, kind) {
    this.file = file
    this.kind = kind
    this.clear()
  }
  clear() {
    this.offset = 0
    this.tail = Buffer.alloc(0)
    this.check = Buffer.alloc(0)
    this.rows = new Map()
    this.leaf = null
    this.cwd = null
    this.bad = 0
    this.stamp = null
    this.sequence = 0
    this.title = ''
    this.pendingQuestion = ''
  }
  read(force = false) {
    const fd = fs.openSync(this.file, 'r')
    try {
      const f = fs.fstatSync(fd),
        identity = [f.dev, f.ino, f.birthtimeMs].join('/')
      if (!force && this.identity === identity && this.offset === f.size && this.stamp === f.mtimeMs)
        return false
      const probe = Buffer.alloc(this.check.length)
      if (
        this.identity !== identity ||
        f.size <= this.offset ||
        (probe.length &&
          (fs.readSync(fd, probe, 0, probe.length, this.offset - probe.length) !== probe.length ||
            !probe.equals(this.check)))
      )
        this.clear()
      this.identity = identity
      this.stamp = f.mtimeMs
      while (this.offset < f.size) {
        const b = Buffer.allocUnsafe(Math.min(65536, f.size - this.offset))
        const n = fs.readSync(fd, b, 0, b.length, this.offset)
        if (!n) throw Error()
        this.offset += n
        this.check = Buffer.from(Buffer.concat([this.check, b.subarray(0, n)]).subarray(-128))
        const bytes = b.subarray(0, n),
          end = bytes.lastIndexOf(10)
        if (end < 0) {
          this.tail = Buffer.concat([this.tail, bytes])
          continue
        }
        const lines = Buffer.concat([this.tail, bytes.subarray(0, end)])
          .toString('utf8')
          .split('\n')
        this.tail = Buffer.from(bytes.subarray(end + 1))
        for (const line of lines)
          if (line.trim())
            try {
              this.add(JSON.parse(line))
            } catch {
              this.bad++
            }
      }
      return true
    } finally {
      fs.closeSync(fd)
    }
  }
  add(r) {
    this.sequence++
    if (r.type === 'title' || r.type === 'custom-title' || r.type === 'ai-title') {
      const title = r.title || r.customTitle || r.aiTitle
      if (typeof title === 'string') this.title = title.trim()
    }
    this.cwd ??= recordDirectory(this.kind, r)
    if (this.kind === 'codex' || this.kind === 'codebuddy') {
      const codex = this.kind === 'codex'
      if (codex && r.type !== 'response_item') return
      const m = codex ? r.payload : r
      if (m?.type === 'message' && m.role === 'user') {
        this.pendingQuestion = question(m.content) || this.pendingQuestion
        return
      }
      if (m?.type !== 'message' || m.role !== 'assistant' || m.phase === 'commentary') return
      const text = assistantText(m.content)
      if (text.trim()) {
        const id = m.id || 'line-' + this.sequence
        this.rows.set(id, { text, question: this.pendingQuestion || this.rows.get(id)?.question })
        this.pendingQuestion = ''
      }
      return
    }
    if (this.kind === 'claude') {
      if (
        r.isSidechain ||
        !r.uuid ||
        !['assistant', 'user', 'system', 'progress', 'attachment'].includes(r.type)
      )
        return
      const text =
        r.type === 'assistant' && r.message?.role === 'assistant' ? assistantText(r.message.content) : ''
      this.rows.set(r.uuid, {
        parent: r.parentUuid,
        text,
        question: r.type === 'user' && !r.isMeta ? question(r.message?.content) : '',
      })
      if (r.type === 'assistant' || r.type === 'user') this.leaf = r.uuid
      return
    }
    if (this.kind === 'history') {
      if (
        typeof r.workspace !== 'string' ||
        typeof r.conversationId !== 'string' ||
        !/^[\w-]+$/.test(r.conversationId)
      )
        return
      const id = r.conversationId,
        time = Number(r.timestamp) || 0
      if (!this.rows.has(id) || this.rows.get(id).time <= time)
        this.rows.set(id, { cwd: r.workspace, time })
    } else if (this.kind === 'agy') {
      if (r.type === 'USER_INPUT' && Number.isInteger(r.step_index))
        this.rows.set(r.step_index, { question: question(r.content) })
      if (
        r.type === 'PLANNER_RESPONSE' &&
        Number.isInteger(r.step_index) &&
        typeof r.content === 'string' &&
        r.content.trim()
      )
        this.rows.set(r.step_index, { text: r.content })
    } else {
      if (r.type === 'session') {
        this.cwd = r.cwd
        return
      }
      if (!r.id) return
      const m = r.message
      const text =
        r.type === 'message' && m?.role === 'assistant' && Array.isArray(m.content)
          ? m.content
              .filter((c) => c?.type === 'text' && typeof c.text === 'string')
              .map((c) => c.text)
              .join('')
          : ''
      this.rows.set(r.id, {
        parent: r.parentId,
        // Keep the parent link but don't consume the pending prompt for tool-only steps.
        text: text.trim() === '.' && m.content.some((c) => c?.type === 'toolCall') ? '' : text,
        question: r.type === 'message' && m?.role === 'user' ? question(m.content) : '',
      })
      this.leaf = r.id
    }
  }
  messages() {
    let records
    if (this.kind === 'codex' || this.kind === 'codebuddy') records = [...this.rows]
    else if (this.kind === 'agy') records = [...this.rows].sort(([a], [b]) => a - b)
    else {
      records = []
      const seen = new Set()
      for (let id = this.leaf; id && !seen.has(id) && this.rows.has(id);) {
        seen.add(id)
        const row = this.rows.get(id)
        records.push([id, row])
        id = row.parent
      }
      records.reverse()
    }
    let prompt = ''
    const out = []
    for (const [id, row] of records) {
      if (row.question) prompt = row.question
      if (!row.text || !/[^\s\u200b-\u200f\u2060]/u.test(row.text)) continue
      const item = { id: String(id), text: row.text }
      if (prompt) item.question = prompt
      out.push(item)
      prompt = ''
    }
    return out
  }
}
function matches(file, cwd, kind = 'omp') {
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(kind === 'codex' ? 524288 : 65536)
    for (const line of buf.toString('utf8', 0, fs.readSync(fd, buf)).split('\n').slice(0, 10)) {
      try {
        const r = JSON.parse(line)
        const directory = recordDirectory(kind, r)
        if (typeof directory === 'string') return norm(directory) === norm(cwd)
      } catch {}
    }
    return false
  } finally {
    fs.closeSync(fd)
  }
}
class Feed {
  constructor(d, cwd, source, emit, thread = null) {
    this.thread = thread
    this.d = d
    this.cwd = cwd
    this.source = source
    this.emit = emit
    this.watchers = new Map()
    this.hist = new Journal(path.join(d.agy, 'history.jsonl'), 'history')
    this.headers = new Map()
    this.projects = new Map()
    this.changed = new Set()
    this.refresh()
  }
  watch(dir, recursive = false) {
    let p = dir
    while (!stat(p)?.isDirectory() && path.dirname(p) !== p) p = path.dirname(p)
    this.needed.add(p)
    if (this.watchers.has(p)) return
    const w = fs.watch(p, { recursive: recursive && p === dir }, (_, name) => {
      const file = name ? path.join(p, String(name)) : p
      if (p === this.d.scratch) {
        this.visualFiles ??= new Set()
        this.visualFiles.add(name || '')
        this.visualTimer ??= setTimeout(() => {
          this.visualTimer = null
          for (const file of this.visualFiles) this.emit('visual-changed', { file })
          this.visualFiles.clear()
        }, 150)
      } else this.schedule(file)
    })
    w.on('error', () => {
      w.close()
      this.watchers.delete(p)
      this.schedule(p)
    })
    this.watchers.set(p, w)
  }
  schedule(file) {
    if (this.closed) return
    this.changed.add(file)
    this.timer ??= setTimeout(() => {
      this.timer = null
      this.refresh()
    }, 500)
  }
  projectCandidates(kind, push) {
    const root = this.d[kind]
    this.watch(root, true)
    if (!stat(root)?.isDirectory()) {
      this.projects.delete(kind)
      return
    }
    const cached = this.projects.get(kind)
    if (cached && ![...this.changed].some((file) => file === root || file.startsWith(root + path.sep))) {
      for (const [file, time] of cached) push(kind, file, time)
      return
    }
    const found = new Map()
    const depth = kind === 'codex' ? 3 : 1
    const visit = (dir, level) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name)
        if (level < depth) {
          if (entry.isDirectory()) visit(file, level + 1)
          continue
        }
        if (!entry.isFile() || !entry.name.endsWith('.jsonl') || entry.name.startsWith('agent-')) continue
        const f = stat(file)
        if (!f) continue
        const previous = this.headers.get(file)
        if (
          !previous ||
          previous.ino !== f.ino ||
          previous.time !== f.mtimeMs ||
          previous.size !== f.size
        ) {
          this.headers.set(file, {
            ino: f.ino,
            time: f.mtimeMs,
            size: f.size,
            ok: matches(file, this.cwd, kind),
          })
        }
        if (this.headers.get(file).ok) found.set(file, f.mtimeMs)
      }
    }
    visit(root, 0)
    this.projects.set(kind, found)
    for (const [file, time] of found) push(kind, file, time)
  }
  candidates() {
    const list = [],
      dir = ompDir(this.d, this.cwd)
    this.watch(dir)
    this.watch(this.d.agy)
    this.watch(this.d.scratch)
    const push = (kind, file, time) => list.push({ kind, file, time, id: key(file.toLowerCase()) })
    for (const kind of projectLogs) {
      try {
        this.projectCandidates(kind, push)
      } catch {
        this.emit('status', { text: kind + ' 会话目录暂不可读' })
      }
    }
    const folders = new Set([dir, ...(this.legacy || [])])
    // Older OMP layouts use shortened names. Only retain exact session.cwd matches.
    if (!this.legacy && stat(this.d.omp)) {
      this.legacy = new Set()
      for (const e of fs.readdirSync(this.d.omp, { withFileTypes: true }))
        if (e.isDirectory() && /^-[^-]/.test(e.name)) folders.add(path.join(this.d.omp, e.name))
    }
    for (const folder of folders)
      if (stat(folder))
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
          if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
          const file = path.join(folder, entry.name),
            f = stat(file)
          if (!f) continue
          const prev = this.headers.get(file)
          if (!prev || prev.ino !== f.ino || prev.size > f.size || this.changed.has(file) || !prev.ok)
            this.headers.set(file, { ino: f.ino, size: f.size, ok: matches(file, this.cwd) })
          if (this.headers.get(file).ok) {
            if (folder !== dir) {
              this.legacy.add(folder)
              this.watch(folder)
            }
            push('omp', file, f.mtimeMs)
          }
        }
    if (stat(this.hist.file)) this.hist.read(this.changed.has(this.hist.file))
    else this.hist.clear()
    for (const [id, r] of this.hist.rows)
      if (norm(r.cwd) === norm(this.cwd)) {
        const file = path.join(this.d.agy, 'brain', id, '.system_generated/logs/transcript_full.jsonl')
        const f = stat(file)
        if (this.source === 'auto' || this.source === key(file.toLowerCase()))
          this.watch(path.dirname(file))
        if (f?.isFile()) push('agy', file, Math.max(f.mtimeMs, r.time))
      }
    return list.sort((a, b) => b.time - a.time || Number(b.id === this.id) - Number(a.id === this.id))
  }
  refresh() {
    this.needed = new Set()
    try {
      const list = this.candidates()
      const c =
        this.source === 'auto'
          ? (this.thread &&
              list.find((x) => x.kind === 'codex' && x.file.endsWith(this.thread + '.jsonl'))) ||
            list[0]
          : list.find((x) => x.id === this.source)
      const selection = { items: list.map(({ kind, id, time }) => ({ kind, id, time })), active: c?.id }
      if (JSON.stringify(selection) !== this.selection) {
        this.selection = JSON.stringify(selection)
        this.emit('sessions', selection)
      }
      if (!c) {
        if (this.id) this.emit('snapshot', { session: null, epoch: nonce(), rev: 0, messages: [] })
        this.id = null
        this.log = null
        this.emit('status', { text: '等待匹配的会话' })
        return
      }
      const fresh = c.id !== this.id || !this.log
      if (fresh) this.log = new Journal(c.file, c.kind)
      this.log.read(this.changed.has(c.file))
      if (c.kind !== 'agy' && (!this.log.cwd || norm(this.log.cwd) !== norm(this.cwd))) throw Error()
      const all = this.log.messages()
      const messages = all.slice(-30)
      const next = new Map(messages.map((m) => [m.id, m]))
      const meta = { total: all.length, kind: c.kind, title: sessionTitle(this.log, all), cwd: this.cwd }
      if (fresh) {
        this.id = c.id
        this.epoch = nonce()
        this.rev = 0
        this.emit('snapshot', { session: c.id, epoch: this.epoch, rev: 0, messages, meta })
      } else {
        const upserts = messages.filter(
          (m) => this.prev.get(m.id)?.text !== m.text || this.prev.get(m.id)?.question !== m.question,
        )
        const removes = [...this.prev.keys()].filter((id) => !next.has(id))
        const order = [...next.keys()]
        if (
          upserts.length ||
          removes.length ||
          JSON.stringify(order) !== JSON.stringify([...this.prev.keys()])
        )
          this.emit('patch', {
            session: c.id,
            epoch: this.epoch,
            rev: ++this.rev,
            upserts,
            removes,
            order,
            meta,
          })
      }
      this.prev = next
      this.emit('status', { text: this.log.bad ? '已跳过异常记录' : '已连接' })
    } catch {
      this.log = null
      this.emit('status', { text: '读取失败，等待文件更新' })
    } finally {
      this.changed.clear()
      for (const [p, w] of this.watchers)
        if (!this.needed.has(p)) {
          w.close()
          this.watchers.delete(p)
        }
    }
  }
  close() {
    this.closed = true
    clearTimeout(this.timer)
    clearTimeout(this.visualTimer)
    for (const w of this.watchers.values()) w.close()
  }
}

function sessionTitle(log, messages) {
  const title = log.title || messages.find((m) => m.question)?.question || ''
  return (
    title.replace(/\s+/g, ' ').slice(0, 40) ||
    log.kind.toUpperCase() + ' · ' + path.basename(log.file, '.jsonl').slice(0, 16)
  )
}

function discover(d) {
  const files = new Map()
  function add(kind, file, cwd) {
    const info = stat(file)
    if (info?.isFile() && info.size && !fs.lstatSync(file).isSymbolicLink())
      files.set(key(file.toLowerCase()), { kind, file, cwd, size: info.size, time: info.mtimeMs })
  }
  function walk(kind, dir, depth) {
    if (!stat(dir)?.isDirectory()) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (depth && entry.isDirectory()) walk(kind, file, depth - 1)
      if (!depth && entry.isFile() && entry.name.endsWith('.jsonl') && !entry.name.startsWith('agent-'))
        add(kind, file)
    }
  }
  for (const kind of ['omp', ...projectLogs]) walk(kind, d[kind], kind === 'codex' ? 3 : 1)
  const history = new Journal(path.join(d.agy, 'history.jsonl'), 'history')
  if (stat(history.file)) history.read()
  for (const [id, row] of history.rows)
    add('agy', path.join(d.agy, 'brain', id, '.system_generated/logs/transcript_full.jsonl'), row.cwd)
  return files
}

// Disk I/O and JSON parsing stay off the HTTP/SSE event loop.
// Only use a freshly discovered local log. No executable, path or shell text
// from the HTTP request or user-editable library metadata enters the command.
function resumePlan({ kind, file }, cwd) {
  const quote = (value) => {
    if (!/^[A-Za-z]:[\\/]/.test(value) || /[\x00-\x1f\x7f-\x9f\u2018-\u201b\u2028\u2029]/.test(value))
      throw Error()
    return "'" + value.replaceAll("'", "''") + "'"
  }
  const flags = new Map([
    ['codex', 'resume'],
    ['claude', '--resume'],
    ['codebuddy', '--resume'],
    ['agy', '--conversation'],
    ['omp', '--resume'],
    ['pi', '--session'],
  ])
  if (!flags.has(kind)) throw Error()
  const name =
    kind === 'agy' ? path.basename(path.resolve(file, '../../..')) : path.basename(file, '.jsonl')
  const id = name.match(/(?:^|[-_])([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i)?.[1]
  const byFile = kind === 'omp' || kind === 'pi'
  if (!byFile && !id) throw Error()
  const arg = byFile ? quote(file) : id
  const command =
    'if (Set-Location -LiteralPath ' +
    quote(cwd) +
    ' -PassThru -ErrorAction Stop) { ' +
    kind +
    ' ' +
    flags.get(kind) +
    ' ' +
    arg +
    ' }'
  return { kind, cwd, command }
}
async function launchResume(plan, exe = 'orca') {
  const { stdout } = await promisify(execFile)(
    exe,
    [
      '--environment',
      'local',
      'terminal',
      'create',
      '--worktree',
      floating,
      '--shell',
      'powershell.exe',
      '--title',
      'Resume · ' + plan.kind,
      '--command',
      plan.command,
      '--json',
    ],
    { windowsHide: true, timeout: 20000 },
  )
  const result = JSON.parse(stdout)
  if (!result.ok || !result.result?.terminal) throw Error()
  return result.result.terminal
}
async function libraryWorker(d) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path.join(d.base, 'library.sqlite'))
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,kind TEXT,cwd TEXT,title TEXT,time REAL,size INTEGER,total INTEGER);
    CREATE TABLE IF NOT EXISTS prefs(id TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE IF NOT EXISTS refs(sid TEXT,idx INTEGER,kind TEXT,PRIMARY KEY(sid,idx,kind));
    CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(sid UNINDEXED,idx UNINDEXED,body,tokenize='trigram');`)
  const pref = (id) => JSON.parse(db.prepare('SELECT value FROM prefs WHERE id=?').get(id)?.value || '{}')
  const save = (id, data) =>
    db.prepare('INSERT OR REPLACE INTO prefs VALUES(?,?)').run(id, JSON.stringify(data))
  // Invalidate affected derived indexes once. Preserve all source logs and user settings.
  if (!pref('journalVersion').toolSteps) {
    db.exec("UPDATE sessions SET size=-1 WHERE kind IN ('omp','pi','claude')")
    save('journalVersion', { toolSteps: 1 })
  }
  let full = pref('settings').full !== false
  let files = new Map(),
    pending = [],
    indexing = false,
    skipped = 0
  const remove = db.prepare('DELETE FROM docs WHERE sid=?')
  const insert = db.prepare('INSERT INTO docs VALUES(?,?,?)')
  const update = db.prepare('INSERT OR REPLACE INTO sessions VALUES(?,?,?,?,?,?,?)')
  function readFile(file) {
    const log = new Journal(file.file, file.kind)
    log.read()
    const cwd = file.cwd || log.cwd
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return null
    const messages = log.messages()
    return { cwd, messages, title: sessionTitle(log, messages) }
  }
  function indexOne(id, file) {
    const parsed = readFile(file)
    if (!parsed) return
    const { cwd, messages, title } = parsed
    db.exec('BEGIN IMMEDIATE')
    try {
      if (db.prepare('SELECT 1 FROM sessions WHERE id=?').get(id)) remove.run(id)
      db.prepare('DELETE FROM refs WHERE sid=?').run(id)
      const ref = db.prepare('INSERT INTO refs VALUES(?,?,?)')
      messages.forEach((m, i) => {
        if (full) insert.run(id, i, (m.question || '') + '\n' + m.text)
        else {
          if (/\$\$|\\\[|\x60{3}(?:math|latex)|\\begin\{align/.test(m.text)) ref.run(id, i, 'math')
          if (/\x60{3}mermaid|::orca-visual|\|[ :\-]+\|[ :\-]+\|/.test(m.text)) ref.run(id, i, 'figure')
        }
      })
      update.run(id, file.kind, cwd, title, file.time, file.size, messages.length)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  function step() {
    if (!pending.length) {
      indexing = false
      parentPort.postMessage({ seq: 0, result: { indexing: false } })
      return
    }
    const [id, file] = pending.pop()
    try {
      indexOne(id, file)
    } catch {
      skipped++
    }
    setImmediate(step)
  }
  function refresh() {
    if (indexing) return
    files = discover(d)
    const old = new Map(
      db
        .prepare('SELECT id,size,time FROM sessions')
        .all()
        .map((row) => [row.id, row]),
    )
    for (const id of old.keys())
      if (!files.has(id)) {
        remove.run(id)
        db.prepare('DELETE FROM refs WHERE sid=?').run(id)
        db.prepare('DELETE FROM sessions WHERE id=?').run(id)
      }
    pending = [...files]
      .filter(([id, f]) => old.get(id)?.size !== f.size || old.get(id)?.time !== f.time)
      .sort((a, b) => a[1].time - b[1].time)
    skipped = 0
    indexing = true
    step()
  }
  function search(q) {
    const filters = {}
    const text = (q.q || '')
      .replace(/\b(project|agent|type|is|after|tag):(\S+)/gi, (_, k, v) => {
        filters[k.toLowerCase()] = v.toLowerCase()
        return ''
      })
      .trim()
      .toLowerCase()
    const matches = []
    const rows = db
      .prepare('SELECT s.*,p.value FROM sessions s LEFT JOIN prefs p ON p.id=s.id ORDER BY s.time DESC')
      .all()
    const byId = new Map()
    for (const row of rows) {
      const settings = JSON.parse(row.value || '{}')
      delete row.value
      row.alias = settings.alias || ''
      row.star = !!settings.star
      row.tags = settings.tags || ''
      if (
        filters.tag &&
        !row.tags
          .toLowerCase()
          .split(/[\s,，]+/)
          .includes(filters.tag)
      )
        continue
      const hay = [row.title, row.alias, row.tags, row.cwd, row.kind].join(' ').toLowerCase()
      const onlyStars = q.star === '1' || filters.is === 'starred'
      if (onlyStars && !row.star && !settings.bookmarks?.length && !settings.notes?.length) continue
      if (onlyStars && settings.bookmarks?.length) row.bookmarks = settings.bookmarks
      if (q.id && row.id !== q.id) continue
      if (q.cwd && norm(q.cwd) !== norm(row.cwd)) continue
      if (
        filters.agent &&
        ![row.kind, { agy: 'antigravity', omp: 'oh-my-pi' }[row.kind]].includes(filters.agent)
      )
        continue
      if (filters.project && !row.cwd.toLowerCase().includes(filters.project)) continue
      if (filters.after && row.time < Date.parse(filters.after)) continue
      byId.set(row.id, row)
      for (const note of settings.notes || []) {
        if (
          filters.type &&
          filters.type !== (note.kind === 'math' ? 'math' : note.kind === 'note' ? 'note' : 'figure')
        )
          continue
        if (text && ![note.text, note.comment, hay].join(' ').toLowerCase().includes(text)) continue
        if (onlyStars || filters.type === 'note' || text)
          matches.push({
            ...row,
            bookmark: note.mid,
            anchor: note.key,
            snippet: '★ ' + (note.comment || note.text).slice(0, 100),
          })
      }
      if (!filters.type && (!text || hay.includes(text))) {
        if (!onlyStars || row.star) matches.push(row)
        if (row.bookmarks)
          for (const id of row.bookmarks) matches.push({ ...row, bookmark: id, snippet: '★ 收藏回答' })
      }
    }
    if (!full && ['math', 'figure'].includes(filters.type)) {
      for (const ref of db.prepare('SELECT * FROM refs WHERE kind=?').iterate(filters.type)) {
        const row = byId.get(ref.sid)
        if (row && (!text || [row.title, row.alias, row.tags].join(' ').toLowerCase().includes(text)))
          matches.push({ ...row, idx: ref.idx, snippet: ref.kind === 'math' ? '公式' : '图表' })
      }
    }
    if (full && filters.type !== 'note' && (text || filters.type)) {
      const query =
        Array.from(text).length >= 3
          ? 'SELECT * FROM docs WHERE body MATCH ?'
          : 'SELECT * FROM docs WHERE instr(lower(body),?)>0'
      const term = Array.from(text).length >= 3 ? '"' + text.replaceAll('"', '""') + '"' : text
      for (const hit of db.prepare(query).iterate(term)) {
        const row = byId.get(hit.sid)
        if (!row) continue
        if (filters.type === 'math' && !/\$\$|\\\[|\x60{3}(?:math|latex)|\\begin\{align/.test(hit.body))
          continue
        if (
          filters.type === 'figure' &&
          !/\x60{3}mermaid|::orca-visual|\|[ :\-]+\|[ :\-]+\|/.test(hit.body)
        )
          continue
        const pos = Math.max(0, hit.body.toLowerCase().indexOf(text))
        matches.push({
          ...row,
          idx: hit.idx,
          snippet: hit.body.slice(Math.max(0, pos - 25), pos + 68).replace(/\s+/g, ' '),
        })
      }
    }
    matches.sort((a, b) => b.time - a.time || (b.idx ?? -1) - (a.idx ?? -1))
    const offset = Math.max(0, Number(q.offset) || 0)
    return {
      items: matches.slice(offset, offset + 60),
      count: matches.length,
      text,
      full,
      indexing,
      remaining: pending.length,
      skipped,
    }
  }
  function handle(q) {
    if (q.action === 'indexState') return { full }
    if (q.action === 'prefs') {
      if (!/^(?:reader|[a-f0-9]{20})$/.test(q.id)) throw Error()
      const settings = pref(q.id)
      if (q.data) {
        const patch = q.data
        for (const prop of [
          'star',
          'alias',
          'tags',
          'scroll',
          'liveScroll',
          'railWidth',
          'railView',
          'uiLanguage',
          'selectionStyle',
          'palette',
          'optimize',
          'tips',
          'tipDelay',
          'rememberRail',
          'startFollow',
          'offset',
          'pins',
          'folds',
          'range',
          'reading',
          'theme',
          'width',
          'leading',
          'gap',
          'wide',
          'wideCode',
          'inline',
          'font',
          'recent',
          'bookmarks',
          'notes',
          'terminalLink',
        ]) {
          if (Object.hasOwn(patch, prop)) settings[prop] = patch[prop]
        }
        save(q.id, settings)
      }
      return settings
    }
    if (q.action === 'clear' || q.action === 'enable') {
      full = q.action === 'enable'
      save('settings', { full })
      pending = []
      db.exec(
        'DELETE FROM docs; DELETE FROM refs; DELETE FROM sessions; VACUUM; PRAGMA wal_checkpoint(TRUNCATE)',
      )
      indexing = false
      files.clear()
      if (full) refresh()
      return { full, indexing }
    }
    // A native text search should not schedule a second full indexing pass.
    if (q.action === 'resolveHits') {
      const known = db.prepare('SELECT 1 FROM sessions WHERE id=?')
      return q.hits.map((h) => ({ ...h, id: files.has(h.id) || known.get(h.id) ? h.id : null }))
    }
    if (
      !files.size ||
      q.refresh === '1' ||
      (['read', 'export', 'plan', 'context'].includes(q.action) && !files.has(q.id))
    )
      refresh()
    if (q.action === 'context') {
      const file = files.get(q.id)
      if (!file) throw Error()
      const row =
        db
          .prepare('SELECT cwd FROM sessions WHERE id=? AND time=? AND size=?')
          .get(q.id, file.time, file.size) || readFile(file)
      const thread =
        file.kind === 'codex' ? path.basename(file.file).match(/([a-f0-9-]{36})\.jsonl$/i)?.[1] : null
      return { cwd: row.cwd, kind: file.kind, thread }
    }
    if (['read', 'export', 'plan'].includes(q.action)) {
      const file = files.get(q.id)
      if (!file) throw Error()
      const parsed = readFile(file)
      if (!parsed) throw Error()
      const { messages, cwd, title } = parsed
      if (q.action === 'plan') {
        const plan = resumePlan(file, cwd)
        if (
          !stat(cwd)?.isDirectory() ||
          !stat(file.file)?.isFile() ||
          fs.lstatSync(file.file).isSymbolicLink()
        )
          throw Error()
        return plan
      }
      if (q.action === 'export') return { messages }
      const total = messages.length
      const bookmarkIndex = q.bookmark
        ? messages.findIndex((m) => m.id === q.bookmark)
        : q.term
          ? messages.findIndex((m) =>
              [m.question, m.text].join('\n').toLowerCase().includes(q.term.toLowerCase()),
            )
          : -1
      if (bookmarkIndex >= 0) q.offset = Math.floor(bookmarkIndex / 20) * 20
      const offset = Math.max(
        0,
        Math.min(
          Number(q.offset) >= total
            ? Math.max(0, Math.floor((total - 1) / 20) * 20)
            : Math.max(0, total - 1),
          Number(q.offset ?? Math.max(0, Math.floor((total - 1) / 20) * 20)),
        ),
      )
      return {
        messages: messages.slice(offset, offset + 20),
        bookmarkIndex,
        total,
        offset,
        cwd,
        title,
        kind: file.kind,
        settings: pref(q.id),
      }
    }
    return search(q)
  }
  parentPort.on('message', ({ seq, q }) => {
    try {
      parentPort.postMessage({ seq, result: handle(q), indexing })
    } catch {
      parentPort.postMessage({ seq, error: true, indexing })
    }
  })
}

function library(d) {
  let worker,
    seq = 0,
    timer
  const jobs = new Map()
  function stop() {
    clearTimeout(timer)
    worker?.terminate()
    worker = null
    for (const job of jobs.values()) job.reject(Error())
    jobs.clear()
  }
  function request(q) {
    clearTimeout(timer)
    if (!worker) {
      worker = new Worker(script, { workerData: { canvasLibrary: d }, execArgv: [] })
      const current = worker
      worker.on('error', () => {
        if (worker === current) stop()
      })
      worker.on('message', ({ seq, result, error, indexing }) => {
        if (worker !== current) return
        clearTimeout(timer)
        const job = jobs.get(seq)
        jobs.delete(seq)
        if (error) job?.reject(Error())
        else job?.resolve(result)
        if (!jobs.size && !indexing) timer = setTimeout(stop, 30000)
      })
    }
    return new Promise((resolve, reject) => {
      jobs.set(++seq, { resolve, reject })
      worker.postMessage({ seq, q })
    })
  }
  return { stop, request }
}

// On-demand Orca bridge. Cache only projected metadata, never terminal previews or outputs.
const execAsync = promisify(execFile)
async function orcaAsync(...args) {
  const { stdout } = await execAsync('orca', [...args, '--json'], {
    windowsHide: true,
    timeout: 18000,
    maxBuffer: 8 * 1024 * 1024,
  })
  const r = JSON.parse(stdout)
  if (!r.ok) throw Error()
  return r.result
}
function inside(base, file) {
  const relative = path.relative(base, file)
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}
function localFile(cwd, name) {
  if (
    typeof name !== 'string' ||
    !name ||
    name.length > 1024 ||
    /^[\\/]{2}|[\x00-\x1f<>|*?"]/.test(name) ||
    name.replace(/^[A-Za-z]:[\\/]/, '').includes(':')
  )
    throw Error()
  const file = path.resolve(cwd, name)
  if (!inside(cwd, file) || !inside(fs.realpathSync(cwd), fs.realpathSync(file))) throw Error()
  const info = fs.lstatSync(file)
  if (!info.isFile() || info.nlink !== 1) throw Error()
  return { file, size: info.size }
}
function previewFile(cwd, name) {
  const { file, size } = localFile(cwd, name)
  const ext = path.extname(file).toLowerCase().slice(1)
  if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext) && size <= 4 * 1024 * 1024) {
    const image =
      'data:image/' + (ext === 'jpg' ? 'jpeg' : ext) + ';base64,' + fs.readFileSync(file).toString('base64')
    return { file, size, image }
  }
  if (['csv', 'tsv', 'txt', 'log', 'md', 'json', 'xyz', 'out', 'inp'].includes(ext)) {
    const fd = fs.openSync(file, 'r')
    try {
      const buf = Buffer.alloc(Math.min(size, 65536))
      const n = fs.readSync(fd, buf)
      const lines = buf.toString('utf8', 0, n).split(/\r?\n/)
      if (lines.at(-1) === '') lines.pop()
      return {
        file,
        size,
        lines: lines.slice(0, 40),
        separator: ext === 'csv' ? ',' : ext === 'tsv' ? '\t' : '',
        truncated: size > n || lines.length > 40,
      }
    } finally {
      fs.closeSync(fd)
    }
  }
  return { file, size }
}
async function changedFiles(cwd) {
  const git = async (...args) =>
    (
      await execAsync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', cwd, ...args], {
        windowsHide: true,
        timeout: 6000,
        maxBuffer: 2 * 1024 * 1024,
      })
    ).stdout
  const root = (await git('rev-parse', '--show-toplevel')).trim()
  const entries = (
    await git('status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=normal', '--', '.')
  )
    .split('\0')
    .filter(Boolean)
  return {
    count: entries.length,
    items: entries.slice(0, 100).map((s) => ({
      state: s.slice(0, 2),
      name: path.relative(cwd, path.resolve(root, s.slice(3))),
      directory: s.endsWith('/'),
    })),
  }
}
function workspaceBridge(catalog, d, native = orcaAsync) {
  const cache = new Map(),
    origins = new Map()
  function memo(k, ttl, refresh, load) {
    const prior = cache.get(k)
    if (prior && (prior.busy || (!refresh && prior.until > Date.now()))) return prior.promise
    const entry = { busy: true }
    entry.promise = load().then(
      (value) => {
        entry.busy = false
        entry.until = Date.now() + ttl
        return value
      },
      (e) => {
        cache.delete(k)
        throw e
      },
    )
    cache.set(k, entry)
    return entry.promise
  }
  const trees = (refresh) =>
    memo('trees', 600000, refresh, async () =>
      (await native('worktree', 'list')).worktrees
        .filter((w) => w.path && !w.isArchived)
        .map((w) => ({ id: w.id, path: w.path, branch: w.branch, name: w.displayName })),
    )
  const terminals = (refresh) =>
    memo('terms', 10000, refresh, async () =>
      (await native('terminal', 'list')).terminals
        .filter((t) => t.connected && !t.orphaned)
        .map((t) => ({
          handle: t.handle,
          instance: t.incarnationId,
          pane: t.tabId + ':' + t.leafId,
          project: t.worktreePath,
          title: t.title,
          kind: t.agentIdentity,
          branch: t.branch,
          tree: t.worktreeId,
        })),
    )
  const agents = (refresh) =>
    memo('agents', 10000, refresh, async () =>
      (await native('agent', 'list')).agents.map((a) => ({
        pane: a.paneKey,
        kind: a.agent,
        state: a.state,
        title: a.title,
        workspace: a.workspace,
        tree: a.worktreeId,
        chat: a.kind === 'chat' ? a.orcaSessionId : undefined,
      })),
    )
  function remember(cwd, q) {
    const handle = q.get('terminal'),
      pane = q.get('pane'),
      thread = q.get('thread')
    if (!handle || !pane) return
    if (origins.size >= 200) origins.delete(origins.keys().next().value)
    origins.set(thread || norm(cwd), { handle, pane, cwd, thread })
  }
  async function request(q) {
    const refresh = q.refresh === true
    if (q.op === 'search') {
      const term = String(q.term || '')
        .trim()
        .slice(0, 240)
      if (!term || term.startsWith('-')) throw Error()
      const r = await native('search', '--query', term, '--limit', '30', '--scope', 'conversation')
      const hits = r.hits.map((h) => ({
        id: h.source?.filePath ? key(path.resolve(h.source.filePath).toLowerCase()) : null,
        title: h.title,
        kind: h.agent,
        cwd: h.cwd,
        snippet: h.evidence?.snippet,
      }))
      return { items: await catalog.request({ action: 'resolveHits', hits }), more: r.truncated }
    }
    if (q.op === 'activities') {
      const [list, terms] = await Promise.all([agents(refresh), terminals(refresh)])
      return {
        items: list.map((a) => ({
          ...a,
          terminal: terms.find((t) => t.pane === a.pane && t.tree === a.tree),
        })),
      }
    }
    if (q.op === 'switch') {
      const t = (await terminals(true)).find(
        (t) => t.handle === q.handle && t.instance === q.instance && t.pane === q.pane,
      )
      if (!t || !termFingerprint(t)) throw Error()
      await native('terminal', 'switch', '--terminal', t.handle)
      return { ok: true }
    }
    if (q.op === 'send') {
      const a = (await agents(true)).find((a) => a.chat && a.chat === q.chat && a.kind === q.kind)
      if (
        !a ||
        typeof q.text !== 'string' ||
        !q.text.trim() ||
        q.text.length > 4000 ||
        q.text.startsWith('-')
      )
        throw Error()
      await native('agent', 'send', a.chat, q.text)
      return { ok: true }
    }
    const { cwd, kind, thread } = await catalog.request({ action: 'context', id: q.id })
    if (!/^[A-Za-z]:[\\/]/.test(cwd) || !stat(cwd)?.isDirectory()) throw Error()
    if (q.scratch && ['preview', 'share'].includes(q.op)) {
      const source = visual(d.scratch, q.name)
      const file = path.join(d.scratch, q.name),
        size = Buffer.byteLength(source)
      if (q.op === 'preview')
        return {
          file,
          size,
          lines: source.slice(0, 4096).split(/\r?\n/).slice(0, 24),
          truncated: source.length > 4096,
          digest: key(source),
        }
      if (q.confirm !== 'publish' || q.digest !== key(source)) throw Error()
      const result = await native('artifacts', 'share', file)
      return { url: result.url || result.artifact?.url || '' }
    }
    if (q.op === 'preview') return previewFile(cwd, q.name)
    if (q.op === 'changes') return changedFiles(cwd)
    if (q.op === 'share') {
      if (q.confirm !== 'publish') throw Error()
      const { file, size } = localFile(cwd, q.name)
      if (!/\.(html?|md)$/i.test(file) || size > 8 * 1024 * 1024) throw Error()
      const result = await native('artifacts', 'share', file)
      return { url: result.url || result.artifact?.url || '' }
    }
    if (q.op === 'terminals') {
      const terms = await terminals(refresh)
      const origin = origins.get(thread) || origins.get(norm(cwd))
      const saved = (await catalog.request({ action: 'prefs', id: q.id })).terminalLink
      const linked = terms.find((t) => saved && saved === termFingerprint(t))
      const items = terms.filter(
        (t) =>
          t === linked ||
          (t.project && norm(t.project) === norm(cwd)) ||
          (origin?.handle === t.handle && origin.pane === t.pane),
      )
      const exact =
        origin &&
        thread &&
        origin.thread === thread &&
        norm(origin.cwd) === norm(cwd) &&
        items.find(
          (t) => t.handle === origin.handle && t.pane === origin.pane && (!t.kind || t.kind === kind),
        )
      return { items, exact: exact || null, linked: linked || null }
    }
    if (q.op === 'bind') {
      const t = (await terminals(true)).find(
        (t) => t.handle === q.handle && t.pane === q.pane && t.instance === q.instance,
      )
      if (!t || !termFingerprint(t)) throw Error()
      await catalog.request({ action: 'prefs', id: q.id, data: { terminalLink: termFingerprint(t) } })
      return { ok: true }
    }
    const work = (await trees(refresh))
      .filter((w) => inside(w.path, cwd))
      .sort((a, b) => b.path.length - a.path.length)[0]
    if (q.op === 'project') return { cwd, work }
    if (!work) throw Error()
    const target = ['--worktree', 'id:' + work.id]
    if (q.op === 'ports') {
      const { ports } = await native('ports', ...target)
      return {
        items: ports
          .filter((p) => Number.isInteger(p.port) && p.port > 0 && p.port <= 65535)
          .map((p) => ({
            port: p.port,
            name: p.processName,
            secure: p.advertisedUrl?.startsWith('https://'),
          })),
      }
    }
    if (q.op === 'open' || q.op === 'diff') {
      const { file } = localFile(cwd, q.name)
      const args = ['file', q.op, file, ...target, '--focus']
      if (q.op === 'open' && Number.isSafeInteger(q.line) && q.line > 0) {
        args.push('--line', String(q.line))
        if (Number.isSafeInteger(q.column) && q.column > 0) args.push('--column', String(q.column))
      }
      if (q.op === 'diff' && q.staged) args.push('--staged')
      await native(...args)
      return { ok: true }
    }
    if (q.op === 'changed') {
      await native('file', 'open-changed', '--mode', 'diff', ...target, '--focus')
      return { ok: true }
    }
    throw Error()
  }
  return { request, remember }
}
function termFingerprint(t) {
  if (!t.handle || !(t.instance || t.incarnationId) || !(t.pane || (t.tabId && t.leafId))) return null
  return key(JSON.stringify([t.handle, t.instance || t.incarnationId, t.pane || t.tabId + ':' + t.leafId]))
}
// Only the active profile's appearance fields cross the loopback boundary.
async function orcaAppearance(root) {
  const system = Intl.DateTimeFormat().resolvedOptions().locale
  let db
  try {
    const { activeProfileId: id } = JSON.parse(
      fs.readFileSync(path.join(root, 'orca-profile-index.json'), 'utf8'),
    )
    if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) throw Error()
    const { DatabaseSync } = await import('node:sqlite')
    db = new DatabaseSync(path.join(root, 'profiles', id, 'profile-state.db'), { readOnly: true })
    const s = JSON.parse(
      db.prepare("SELECT payload FROM profile_state_documents WHERE domain='settings'").get().payload,
    )
    const safeName = (x) => (typeof x === 'string' ? x.slice(0, 120) : '')
    const colors = (o) =>
      Object.fromEntries(
        Object.entries(o || {}).filter(
          ([k, v]) =>
            /^[A-Za-z]{2,24}$/.test(k) && typeof v === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v),
        ),
      )
    const custom = []
    for (const x of Array.isArray(s.terminalCustomThemes) ? s.terminalCustomThemes : []) {
      const c = colors(x.colors || x.theme)
      if (c.foreground && c.background)
        custom.push({ id: 'custom:' + safeName(x.id), name: safeName(x.name), colors: c })
    }
    for (const [key, v] of Object.entries(s.terminalPluginPalettes || {})) {
      const c = colors(v?.colors || v)
      if (key.startsWith('plugin:') && c.foreground && c.background)
        custom.push({ id: safeName(key), name: safeName(v?.name || key), colors: c })
    }
    return {
      system,
      available: true,
      language: safeName(s.uiLanguage),
      mode: safeName(s.theme),
      separate: !!s.terminalUseSeparateLightTheme,
      dark: safeName(s.terminalThemeDark) || 'Ghostty Default Style Dark',
      light: safeName(s.terminalThemeLight) || 'Builtin Tango Light',
      darkOverrides: colors(s.terminalColorOverrides),
      lightOverrides: colors(s.terminalColorOverridesLight),
      custom,
    }
  } catch {
    return { system, available: false }
  } finally {
    db?.close()
  }
}
async function listen(d, launch = launchResume, host = {}) {
  const catalog = library(d)
  const viewers = new Set()
  const workspace = workspaceBridge(
    {
      request(q) {
        if (q.action === 'context' && q.id) {
          for (const { feed } of viewers) {
            if (feed?.id !== q.id || !feed?.log) continue
            const { file, kind } = feed.log
            const thread =
              kind === 'codex' ? path.basename(file).match(/([a-f0-9-]{36})\.jsonl$/i)?.[1] : null
            return { kind, thread, cwd: feed.cwd }
          }
        }
        return catalog.request(q)
      },
    },
    d,
    host.native,
  )
  let lastTarget = null,
    lastThread = null
  function checkIdle() {
    host.activity?.(viewers.size)
  }
  function activateTarget(cwd, q) {
    lastTarget = { cwd, stamp: nonce() }
    lastThread = /^[a-f0-9-]{36}$/i.test(q.get('thread') || '') ? q.get('thread') : null
    workspace.remember(cwd, q)
    for (const viewer of viewers)
      if (viewer.global) {
        viewer.send('target', lastTarget)
        const feed = viewer.feed
        if (feed?.source === 'auto' && norm(feed.cwd) === norm(cwd) && feed.thread !== lastThread) {
          feed.thread = lastThread
          feed.refresh()
        }
      }
  }
  const launching = new Set()
  const token = nonce(),
    instance = nonce()
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    const fail = (n) => {
      res.writeHead(n)
      res.end()
    }
    const json = (o) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(o))
    }
    try {
      const origin = 'http://127.0.0.1:' + server.address().port
      const u = new URL(req.url, origin),
        q = u.searchParams
      if (
        'http://' + req.headers.host !== origin ||
        u.origin !== origin ||
        (req.headers.origin && req.headers.origin !== origin)
      )
        return fail(403)
      if (await host.route?.({ u, req, res, json, fail, page })) return
      if (
        (req.method !== 'GET' &&
          !(req.method === 'POST' && ['/library', '/activate'].includes(u.pathname))) ||
        'http://' + req.headers.host !== origin ||
        u.origin !== origin ||
        (req.headers.origin && req.headers.origin !== origin) ||
        (q.get('token') !== token && !host.authorize?.(q.get('token'), u))
      )
        return fail(403)
      if (u.pathname === '/library') {
        const data = Object.fromEntries(q)
        if (req.method === 'POST') {
          if (req.headers['content-type'] !== 'application/json') return fail(400)
          let body = ''
          req.setEncoding('utf8')
          for await (const chunk of req) {
            body += chunk
            if (body.length > 65536) return fail(413)
          }
          Object.assign(data, JSON.parse(body))
        } else if (data.data || ['clear', 'enable'].includes(data.action)) return fail(405)
        if (data.action === 'workspace') {
          if (
            req.method !== 'POST' ||
            req.headers.origin !== origin ||
            req.headers['x-canvas-action'] !== 'workspace'
          )
            return fail(403)
          return json(await workspace.request(data))
        }
        if (data.action === 'resume') {
          if (
            req.method !== 'POST' ||
            req.headers.origin !== origin ||
            req.headers['x-orca-resume'] !== '1'
          )
            return fail(403)
          if (!/^[0-9a-f]{20}$/.test(data.id)) return fail(400)
          if (launching.has(data.id)) return fail(409)
          launching.add(data.id)
          try {
            const plan = await catalog.request({ action: 'plan', id: data.id })
            if (plan.command !== data.expected) return fail(409)
            const created = await launch(plan)
            if (created && termFingerprint(created))
              await catalog
                .request({ action: 'prefs', id: data.id, data: { terminalLink: termFingerprint(created) } })
                .catch(() => {})
            return json({ ok: true })
          } finally {
            launching.delete(data.id)
          }
        }
        return json(await catalog.request(data))
      }
      if (u.pathname === '/activate' && req.method === 'POST') {
        const cwd = q.get('cwd')
        if (!cwd || !path.isAbsolute(cwd) || /^[\\/]{2}/.test(cwd)) return fail(400)
        activateTarget(cwd, q)
        return json({ ok: true })
      }
      if (u.pathname === '/appearance')
        return json(
          await orcaAppearance(
            process.env.ORCA_USER_DATA_PATH || path.join(process.env.APPDATA || d.base, 'Orca'),
          ),
        )
      if (u.pathname === '/health') return json({ instance })
      if (u.pathname === '/visual') return json({ html: visual(d.scratch, q.get('file') || '') })
      if (u.pathname !== '/' && u.pathname !== '/events') return fail(404)
      const cwd = q.get('cwd')
      if (!cwd || !path.isAbsolute(cwd) || cwd.startsWith('\\\\') || cwd.startsWith('//')) return fail(400)
      if (u.pathname === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        return res.end(fs.readFileSync(page))
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
      const send = (type, data) => {
        res.write('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n')
      }
      const viewer = { send, global: q.get('global') === '1' }
      viewers.add(viewer)
      host.connected?.(q.get('token'), res)
      checkIdle()
      res.on('close', () => {
        viewer.feed?.close()
        viewers.delete(viewer)
        checkIdle()
      })
      if (viewer.global && lastTarget && lastTarget.stamp !== q.get('seen')) send('target', lastTarget)
      if (q.get('source') === 'history') send('status', { text: '历史阅读' })
      else
        viewer.feed = new Feed(
          d,
          path.resolve(cwd),
          q.get('source') || 'auto',
          send,
          viewer.global && lastTarget && norm(lastTarget.cwd) === norm(cwd) ? lastThread : null,
        )
    } catch {
      if (!res.headersSent) fail(404)
      else res.end()
    }
  })
  await new Promise((ok, no) => server.once('error', no).listen(0, '127.0.0.1', ok))
  server.on('close', () => catalog.stop())
  checkIdle()
  return {
    server,
    viewers,
    catalog,
    activateTarget,
    data: { port: server.address().port, token, instance, pid: process.pid },
  }
}

const endpoint = (data, route) => 'http://127.0.0.1:' + data.port + route + '?token=' + data.token

if (parentPort && workerData?.canvasLibrary) await libraryWorker(workerData.canvasLibrary)
export {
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
}
