import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { Freestyle } from '../public/live.js'
import { trainingSnapshot } from '../public/journal.js'

test('PCM tap keeps silence, clips extremes, and ends at the last recorded sample with mic gated independently', async () => {
  const messages = []
  const sandbox = {
    sampleRate: 8,
    currentFrame: 100,
    AudioWorkletProcessor: class {
      constructor() {
        this.port = { postMessage: (x) => messages.push(x) }
      }
    },
    registerProcessor: (_, C) => (sandbox.rec = new C()),
  }
  vm.runInNewContext(await readFile(new URL('../public/pcm.js', import.meta.url), 'utf8'), sandbox)
  const send = (data) => sandbox.rec.port.onmessage({ data })
  const render = () => {
    const out = new Float32Array(3)
    const active = sandbox.rec.process([[[1, -1, 0.5]], [[0.25, 0, -0.25]]], [[out]])
    assert.ok(out.every((x) => x === 0))
    sandbox.currentFrame += 3
    return active
  }
  render()
  assert.equal(messages.length, 0)
  send({ type: 'start', muted: false })
  render()
  send({ type: 'mute', muted: true })
  render()
  send({ type: 'mute', muted: false })
  render()
  send({ type: 'stop' })
  assert.equal(render(), false)
  assert.deepEqual(
    messages.filter((m) => m.frame != null).map((m) => m.frame),
    [103, 106, 109],
  )
  const chunks = messages.filter((m) => m.type === 'chunk').map((m) => Buffer.from(m.buffer))
  assert.deepEqual(
    chunks.map((c) => c.length),
    [32, 4],
  )
  const data = Buffer.concat(chunks)
  const left = (i) => data.readInt16LE(4 * i)
  const right = (i) => data.readInt16LE(4 * i + 2)
  assert.deepEqual(
    Array.from({ length: 9 }, (_, i) => left(i)),
    [32767, -32768, 16384, 0, 0, 0, 32767, -32768, 16384],
  )
  assert.deepEqual(
    Array.from({ length: 9 }, (_, i) => right(i)),
    [8192, 0, -8192, 8192, 0, -8192, 8192, 0, -8192],
  )
  assert.equal(messages.at(-1).type, 'end')
})

test('archive retains the chosen goals, timed partial transcripts, mentor decisions and delivery without sharing the log', async (t) => {
  const p = new Freestyle(
    { topic: 'scene', selection: 'manual', plan: ['followup', 'story'], device: 'private-device' },
    { change() {} },
  )
  p.ctx = { sampleRate: 48000, currentTime: 3.25 }
  p.record = { log: [], fragments: [], coaching: [], observations: [], assessments: 0 }
  const studio = {
    lessons: { scene: { seed: 'chosen seed' }, untouched: { seed: 'private-topic' } },
    mentorModel: 'coach',
  }
  p.record.training = trainingSnapshot(p, studio)
  studio.lessons.scene.seed = 'newer seed'
  assert.equal(p.record.training.seed, 'chosen seed')
  assert.deepEqual(
    p.record.training.goals.map((g) => g.id),
    p.plan,
  )
  assert.doesNotMatch(JSON.stringify(p.record), /private-device|private-topic/)
  let turn
  p.dc = { readyState: 'open', send: (s) => (turn = JSON.parse(s)) }
  const ev = {
    type: 'session.input_transcript.delta',
    start_ms: 200,
    end_ms: 850,
    delta: 'Who sent it?',
    event_id: 'first',
  }
  p.message(ev)
  p.message(ev)
  clearTimeout(p.debounce)
  assert.deepEqual(p.record.fragments, [[0, 156000, 200, 850, 'u1', 'user', 'Who sent it?']])
  p.lastInput = performance.now() - 2000
  let payload
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    payload = opts.body
    return Response.json({
      focus: 'story',
      direction: 'Tell a story.',
      engine: { model: 'test', tier: 'fast' },
      observations: [{ id: 'followup', turnId: 'u1', state: 'independent' }],
    })
  })
  await p.process()
  assert.doesNotMatch(payload, /fragments|training|chosen seed|ctxFrame|private-device/)
  p.message({ type: 'session.instructions.appended', client_event_id: turn.event_id })
  const [request, sent, result, accepted] = p.record.log
  assert.deepEqual(request.targets, ['u1'])
  assert.equal(request.request, result.request)
  assert.equal(result.action, 'sent')
  assert.equal(result.engine.model, 'test')
  assert.equal(p.record.observations[result.observationStart].turnId, 'u1')
  assert.equal(p.record.coaching[sent.index].focus, 'story')
  assert.equal(accepted.type, 'steer.accepted')
  assert.equal(accepted.index, sent.index)
  p.shutdown()
})
