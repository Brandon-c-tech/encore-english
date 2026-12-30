import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, cp, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { loadPack, validatePack } from '../pack.mjs'

const demo = fileURLToPath(new URL('../packs/demo/', import.meta.url))
const server = fileURLToPath(new URL('../server.mjs', import.meta.url))
const run = promisify(execFile)
test('only presentation settings reach the browser profile', async () => {
  const loaded = await loadPack(demo)
  assert.equal(loaded.profile.partner, 'Alex')
  assert.equal(loaded.files.size, loaded.scenes.length * 23)
  for (const field of ['redactions', 'role', 'learnerRole', 'background'])
    assert.ok(!(field in loaded.profile))
  const { pack, scenes, lessons, phrases } = loaded
  const check = () => validatePack(pack, scenes, lessons, phrases)
  pack.sources.notes = ['javascript:void(0)', 'Notes']
  assert.throws(check, /sources/)
  pack.sources.notes = ['https://example.org/', 'Notes']
  check()
  scenes[1].id = scenes[0].id
  assert.throws(check, /ID/)
})
test('missing private media fails before starting and never falls through to a demo file', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'encore-pack-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await cp(demo, dir, { recursive: true })
  const path = join(dir, 'pack.json')
  const pack = JSON.parse(await readFile(path, 'utf8'))
  await writeFile(path, JSON.stringify({ ...pack, partner: 'Morgan', redactions: ['local-only-name'] }))
  const { files, profile } = await loadPack(dir)
  assert.equal(profile.partner, 'Morgan')
  assert.ok(!JSON.stringify(profile).includes('local-only-name'))
  await unlink(join(dir, 'voice', [...files][0]))
  await assert.rejects(loadPack(dir), /voice\//)
  const env = { ...process.env, PORT: '4221', ENCORE_DEMO_PORT: '4222', ENCORE_PACK: dir }
  await assert.rejects(run(process.execPath, [server, '--launch-info'], { env }), /voice\//)
  const { stdout } = await run(process.execPath, [server, '--launch-info', '--demo'], { env })
  assert.equal(stdout.trim(), '4222 demo')
})
test('an explicit demo selects an independent port even when private variables exist', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'encore-demo-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const vars = {
    ENCORE_PACK: demo,
    ENCORE_DATA: join(base, 'personal'),
    ENCORE_DEMO_DATA: join(base, 'demo'),
  }
  const env = { ...process.env, ...vars, PORT: '4200', ENCORE_DEMO_PORT: '4201' }
  const [personal, publicRun] = await Promise.all(
    [[], ['--demo']].map((args) => run(process.execPath, [server, '--launch-info', ...args], { env })),
  )
  assert.equal(personal.stdout.trim(), '4200 personal')
  assert.equal(publicRun.stdout.trim(), '4201 demo')
})
