export async function plan(host, layout, signal) {
  const fail = code => ({ ok: false, code })
  if (!['floating', 'split', 'diagnose'].includes(layout)) return fail('INVALID_LAYOUT')
  if (signal?.aborted) return fail('CANCELLED')
  if (!host.has('workspace.readContext') || !host.has('workspace.list')) return fail('API_UNAVAILABLE')
  const call = method => host.call(method, {}, { signal })
  try {
    const id = (await call('workspace.readContext'))?.workspaceId
    if (!id) return fail('NO_CONTEXT')
    const result = await call('workspace.list')
    const matches = result.workspaces.filter(w => w.id === id)
    if (matches.length !== 1) return fail('UNRESOLVED_WORKSPACE')
    const workspace = matches[0]
    if (workspace.hostId !== 'local') return fail('HOST_UNVERIFIED')
    if (!/^[a-z]:[\\/]/i.test(workspace.path) || /[\0\r\n]/.test(workspace.path))
      return fail('UNSUPPORTED_PATH')
    if ((await call('workspace.readContext'))?.workspaceId !== id) return fail('CONTEXT_CHANGED')
    if (signal?.aborted) return fail('CANCELLED')
    return { ok: true, layout, workspaceId: id, cwd: workspace.path }
  } catch {
    return fail(signal?.aborted ? 'CANCELLED' : 'HOST_READ_FAILED')
  }
}

