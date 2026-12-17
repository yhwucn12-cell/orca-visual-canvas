import test from 'node:test'
import assert from 'node:assert/strict'
import { loadPackage } from './test-path.mjs'
const { place } = await loadPackage('worker.mjs')
const { serve } = await loadPackage('service.mjs')

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
async function scenario(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'place-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const server = await serve({ home })
  t.after(() => server.shutdown())
  const tabs = []
  let attempts = 0
  const cli = async (args) => {
    const slot = args[args.indexOf('--worktree') + 1]
    if (args[1] === 'list') return { tabs: tabs.filter((tab) => tab.slot === slot) }
    if (args[1] === 'create') {
      attempts++
      const url = args[args.indexOf('--url') + 1]
      assert.equal(new URL(url).search, '')
      tabs.push({ url: url.split('#')[0], browserPageId: 'page-' + attempts, slot, active: true })
      if (attempts === 1) throw Error('Simulate timeout after successful creation')
      return {}
    }
    throw Error('Unexpected host action')
  }
  const open = (name, split = false, check, auto) =>
    place(server, { cwd: name }, 'id:' + name, split, cli, check, auto)
  return { server, tabs, open }
}

test('late create, floating reuse and split isolation', async (t) => {
  const { server, tabs, open } = await scenario(t)
  assert.equal(await open('one'), 'FLOATING')
  assert.equal(await open('one'), 'REUSED')
  assert.equal(await open('two'), 'REUSED')
  assert.equal(tabs.length, 1)
  assert.equal([...server.views.values()][0].cwd, 'two')
  assert.equal(await open('two', true), 'SPLIT')
  assert.equal(await open('two', true), 'REUSED')
  assert.equal(await open('one', true), 'SPLIT')
  assert.equal(tabs.length, 3)
})
test('a focus change cancels before any create', async (t) => {
  const { tabs, open } = await scenario(t)
  await assert.rejects(
    open('one', false, async () => {
      throw Error('CONTEXT_CHANGED')
    }),
    /CONTEXT_CHANGED/,
  )
  assert.equal(tabs.length, 0)
})

test('lock and automatic calls never replace a different active project', async (t) => {
  const { open, server } = await scenario(t)
  await open('one')
  const view = [...server.views.values()][0]
  view.locked = true
  assert.equal(await open('two'), 'PROJECT_LOCKED')
  view.locked = false
  assert.equal(await open('two', false, undefined, true), 'PROJECT_LOCKED')
  assert.equal(view.cwd, 'one')
  assert.equal(await open('one', false, undefined, true), 'REUSED')
})
