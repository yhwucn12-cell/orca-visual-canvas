import { gateway } from './agents.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { plan } from './plan.mjs'

import { serve } from './service.mjs'
import { norm } from './canvas-core.mjs'
const same = (a, b) => norm(a) === norm(b)

const exec = promisify(execFile)
let gatewayStop,
  service,
  queue = Promise.resolve(),
  generation = 0
function stop() {
  generation++
  service?.shutdown()
  service = null
}
export function deactivate() {
  gatewayStop?.()
  gatewayStop = null
  stop()
}

function executable() {
  const locations = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs/orca/resources/bin/orca.exe'),
    path.join(process.env.ProgramFiles || '', 'Orca/resources/bin/orca.exe'),
    path.resolve(path.dirname(process.execPath), 'resources/bin/orca.exe'),
  ]
  const exe = locations.find((p) => path.isAbsolute(p) && fs.existsSync(p))
  if (!exe) throw Error('CLI_MISSING')
  return exe
}
async function cli(args, signal) {
  const exe = executable()
  const { stdout } = await exec(exe, [...args, '--environment', 'local', '--json'], {
    windowsHide: true,
    cwd: path.dirname(exe),
    timeout: 12000,
    signal,
    maxBuffer: 4 * 1024 * 1024,
  })
  const r = JSON.parse(stdout)
  if (!r.ok) throw Error('CLI_FAILED')
  return r.result
}
async function verify(target, signal) {
  if (process.platform !== 'win32') throw Error('WINDOWS_ONLY')
  const drive = target.cwd[0].toUpperCase()
  if (!/^[A-Z]$/.test(drive)) throw Error('INVALID_DRIVE')
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const { stdout } = await exec(
    powershell,
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "[IO.DriveInfo]::new('" + drive + "').DriveType.ToString()",
    ],
    { cwd: path.dirname(powershell), windowsHide: true, signal, timeout: 6000 },
  )
  if (
    stdout.trim() !== 'Fixed' ||
    !fs.statSync(target.cwd).isDirectory() ||
    !same(fs.realpathSync.native(target.cwd), target.cwd)
  )
    throw Error('NOT_LOCAL')
  const worktree = 'id:' + target.workspaceId
  const { worktree: w } = await cli(['worktree', 'show', '--worktree', worktree], signal)
  if (w?.id !== target.workspaceId || w.hostId !== 'local' || !same(w.path, target.cwd))
    throw Error('CLI_UNVERIFIED')
  return worktree
}
export async function place(
  server,
  target,
  worktree,
  split,
  call,
  check = async () => {},
  automatic = false,
) {
  const slot = split ? worktree : 'floating'
  const scope = ['--worktree', split ? worktree : 'id:global-floating-terminal']
  const list = async () => (await call(['tab', 'list', ...scope])).tabs
  const tabs = await list()
  await check()
  const existing = [...server.views.values()].find((v) => v.slot === slot)
  const find = (items, v) => items.find((tab) => tab.url?.split('#')[0] === server.origin + v.path)
  if (existing) {
    const tab = find(tabs, existing)
    if (tab && (existing.res || (existing.ticket && existing.expires > Date.now()))) {
      if (!same(existing.cwd, target.cwd)) {
        if (existing.locked || automatic) return 'PROJECT_LOCKED'
        server.reset(existing, target.cwd)
      }
      if (automatic) {
        server.suggest?.(existing, automatic)
        return 'REUSED'
      }
      if (!tab.active) await call(['tab', 'switch', ...scope, '--page', tab.browserPageId])
      return 'REUSED'
    }
    if (existing.res) throw Error('VIEW_UNVERIFIED')
    server.views.delete(existing.path)
  }
  const v = server.create(target.cwd, slot)
  server.suggest?.(v, automatic || {})
  const url = server.origin + v.path + '#' + v.ticket
  const stale = existing && find(tabs, existing)
  try {
    if (stale) {
      await call(['goto', '--page', stale.browserPageId, '--expect-url', stale.url, '--url', url])
      if (!stale.active) await call(['tab', 'switch', ...scope, '--page', stale.browserPageId])
    } else await call(['tab', 'create', ...scope, '--url', url, ...(split ? ['--split', 'right'] : [])])
  } catch {
    const found = await list().catch(() => null)
    if (!found) throw Error('VIEW_UNVERIFIED')
    if (!find(found, v)) throw Error('CREATE_FAILED')
  }
  const tab = find(await list().catch(() => []), v)
  if (!tab) throw Error('VIEW_UNVERIFIED')
  if (!split && !tab.active) await call(['tab', 'switch', ...scope, '--page', tab.browserPageId])
  return split ? 'SPLIT' : 'FLOATING'
}

async function run(orca, layout, signal, version, auto) {
  if (version !== generation || signal?.aborted) return 'CANCELLED'
  const target = await plan(orca.host, layout, signal)
  if (layout === 'diagnose' && target.code === 'UNRESOLVED_WORKSPACE') {
    const context = await orca.host.call('workspace.readContext', {}, { signal })
    const list = await orca.host.call('workspace.list', {}, { signal })
    return {
      status: target.code,
      floating: context.workspaceId === 'global-floating-terminal',
      listed: list.workspaces.length,
      matches: list.workspaces.filter((w) => w.id === context.workspaceId).length,
      truncated: list.truncated,
    }
  }
  if (!target.ok) return 'Visual Canvas · ' + target.code
  if (
    auto &&
    (auto.workspaceId !== target.workspaceId ||
      typeof auto.cwd !== 'string' ||
      !path.isAbsolute(auto.cwd) ||
      !same(auto.cwd, target.cwd))
  )
    return 'CONTEXT_CHANGED'
  let worktree
  try {
    worktree = await verify(target, signal)
  } catch (e) {
    return (
      'Visual Canvas · ' +
      (['WINDOWS_ONLY', 'NOT_LOCAL', 'CLI_MISSING'].includes(e.message) ? e.message : 'CLI_UNVERIFIED')
    )
  }
  if (layout === 'diagnose')
    return {
      agentBridge: !!gatewayStop,
      library: service
        ? await service.checkLibrary().then(
            () => true,
            () => false,
          )
        : null,
      status: 'READY',
      platform: process.platform,
      node: process.versions.node,
      running: !!service,
      active: [...(service?.views.values() || [])].filter((v) => v.res).length,
    }
  const check = async () => {
    const ctx = await orca.host.call('workspace.readContext', {}, { signal })
    if (ctx?.workspaceId !== target.workspaceId || version !== generation || signal?.aborted)
      throw Error('CONTEXT_CHANGED')
  }
  try {
    await check()
    if (!service) {
      const next = await serve({
        checkHost: () => orca.host.call('workspace.readContext', {}, { signal: AbortSignal.timeout(8000) }),
        native: (...args) => cli(args),
        exe: executable(),
        onStop: () => {
          if (service === next) service = null
        },
      })
      if (version !== generation || signal?.aborted) {
        next.shutdown()
        return 'CANCELLED'
      }
      service = next
    }
    const call = (args) => {
      if (signal?.aborted || version !== generation) throw Error('CANCELLED')
      return cli(args, signal)
    }
    try {
      return await place(service, target, worktree, layout === 'split', call, check, auto)
    } catch (e) {
      if (auto || layout === 'split' || ['CONTEXT_CHANGED', 'VIEW_UNVERIFIED'].includes(e.message)) throw e
      await check()
      return await place(service, target, worktree, true, call, check)
    }
  } catch (e) {
    return 'Visual Canvas · ' + (e.message === 'CONTEXT_CHANGED' ? e.message : 'PLACEMENT_FAILED')
  }
}
export default function activate(orca) {
  const ensure = (data, { signal }) => {
    const version = generation
    queue = queue
      .then(() => run(orca, data?.split === true ? 'split' : 'floating', signal, version, data || {}))
      .catch(() => 'HOST_READ_FAILED')
    return queue
  }
  orca.panels.handle('canvas.ensure', ensure)
  gateway((data) => ensure(data, { signal: AbortSignal.timeout(30000) }))
    .then((close) => {
      gatewayStop = close
    })
    .catch(() => console.warn('Canvas: agent bridge unavailable'))
  for (const [cmd, layout] of Object.entries({
    'canvas.diagnose': 'diagnose',
    'canvas.open': 'floating',
    'canvas.split': 'split',
    'canvas.stop': 'stop',
  })) {
    const handler = (_, { signal }) => {
      if (layout === 'stop') {
        stop()
        return 'Visual Canvas · 已停止'
      }
      const version = generation
      queue = queue
        .then(() => run(orca, layout, signal, version))
        .catch(() => 'Visual Canvas · HOST_READ_FAILED')
      return queue
    }
    orca.commands.register(cmd, handler)
    // Local development tests use Orca's panel-request bridge with exactly the command handler.
    orca.panels.handle(cmd, handler)
  }
}
