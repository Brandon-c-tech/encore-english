import test from 'node:test'
import assert from 'node:assert/strict'
import { recap } from '../recap.mjs'
import { freestyleReview } from '../public/recap.js'

function sample() {
  return {
    plan: ['followup', 'priority'],
    focus: 'freestyle',
    durationMs: 65000,
    id: 'private-id',
    turns: [
      {
        id: 'a',
        at: 2400,
        role: 'assistant',
        text: 'Hey Alex, my friend joined that club three times.',
        cue: { reply: 'private-cue' },
      },
      { id: 'b', at: 9600, role: 'user', text: 'Oh, I see.' },
      { id: 'c', at: 12450, role: 'assistant', text: 'Do we need tables or chairs first?' },
      { id: 'd', at: 15300, role: 'user', text: 'We should start with chairs. Then get tables.' },
      {
        id: 'e',
        at: 21020,
        role: 'user',
        text: 'Write to somebody@example.com and visit https://example.com/test.',
      },
    ],
    observations: [
      {
        id: 'followup',
        turnId: 'b',
        state: 'missed',
        at: 500,
        quote: 'I see.',
        reason: '没跟进三次这个细节。',
        suggestion: 'What brought her back?',
        topic: 'private-topic',
      },
    ],
  }
}
function response() {
  return {
    best: { turn: 3, quote: 'We should start with chairs.', why: '你先给出了优先级。' },
    rewrites: [
      {
        turn: 3,
        original: 'We should start with chairs. Then get tables.',
        why: '用先后顺序说清楚先搬什么。',
        casual: 'Let’s grab the chairs before we tackle the tables.',
        clear: 'The chairs are our first priority, followed by the tables.',
      },
    ],
    bridges: [
      {
        heardTurn: 0,
        heard: 'my friend joined that club three times.',
        replyTurn: 1,
        original: 'I see.',
        reply: 'Three times? What made them come back?',
        reason: '重复数字，邀请对方补充细节。',
      },
    ],
    next: '下次试着重复一个数字再追问。',
  }
}
const answer = (result) => Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] })

test('recap submits only redacted text, goals and limited observations, then locates real turns', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => answer(response()))
  const record = sample()
  const result = await recap('test-only', record)
  assert.equal(fetch.mock.callCount(), 1)
  const options = fetch.mock.calls[0].arguments[1]
  const body = JSON.parse(options.body)
  assert.equal(body.store, false)
  assert.equal(body.response_format.json_schema.strict, true)
  assert.doesNotMatch(options.body, /private-|test-only|somebody@|example\.com|Alex|12450/)
  assert.match(body.messages[1].content, /missed/)
  assert.equal(result.strengthAt, 15300)
  assert.equal(result.rewrites[0].at, 15300)
  assert.equal(result.bridges[0].at, 2400)
  assert.equal(result.bridges[0].userAt, 9600)
  const html = freestyleReview({ ...record, recap: result })
  assert.match(html, /data-act="seek" data-id="9600"/)
  assert.doesNotMatch(html, /data-id="500"|data-act="makeRecap"/)
  assert.match(html, /Three times\? What made them come back\?/)
})

test('reject cross-speaker, fabricated, nonadjacent and duplicate suggestions without retrying', async (t) => {
  const draft = response()
  const fetch = t.mock.method(globalThis, 'fetch', async () => answer(draft))
  const changed = { ...draft.rewrites[0], turn: 1, original: 'Oh, I see.' }
  draft.rewrites.unshift(
    { ...changed, clear: changed.casual },
    { ...changed, original: 'I think so.' },
    { ...changed, turn: 2, original: 'Do we need tables or chairs first?' },
  )
  draft.bridges.unshift(
    { ...draft.bridges[0], heard: 'I am tired.' },
    { ...draft.bridges[0], replyTurn: 3, original: 'We should start with chairs.' },
  )
  draft.bridges.push(draft.bridges[2])
  draft.best.turn = 0
  const result = await recap('test-only', sample())
  assert.equal(result.strength, '')
  assert.equal(result.rewrites.length, 1)
  assert.equal(result.bridges.length, 1)
  draft.rewrites.pop()
  draft.rewrites.push({ ...changed, turn: 4, original: 'private' })
  draft.bridges = []
  await assert.rejects(recap('test-only', sample()), /核对/)
  assert.equal(fetch.mock.callCount(), 2)
})

test('silent calls stay local, service failures use safe errors', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('sensitive', { status: 429 }))
  await assert.rejects(recap('', sample()), /配置/)
  await assert.rejects(recap('key', { turns: [{ role: 'user', text: 'uh...', at: 20 }] }), /足够/)
  assert.equal(fetch.mock.callCount(), 0)
  await assert.rejects(recap('key', sample()), /受限/)
  fetch.mock.mockImplementation(async () => answer({ next: 'partial' }))
  await assert.rejects(recap('key', sample()), /核对/)
})

test('observation advice remains usable without a recap, with transcript and feedback HTML escaped', () => {
  const record = sample()
  record.observations[0].suggestion = '<img onerror="alert(1)">'
  const html = freestyleReview(record, { pending: true })
  assert.match(html, /data-act="makeRecap" disabled/)
  assert.match(html, /&lt;img/)
  assert.doesNotMatch(html, /<img/)
  assert.match(html, /提示|可再试/)
  const draft = response()
  draft.rewrites[0].casual = '<script>alert(1)</script>'
  draft.rewrites[0].at = '5" onclick="malicious'
  draft.next = '<em>Task</em>'
  const complete = freestyleReview({ ...record, recap: draft })
  assert.doesNotMatch(complete, /<script|<em>|onclick=/)
  assert.match(complete, /&lt;script&gt;/)
})

test('recap excludes pack-specific aliases without changing local turns', async (t) => {
  const data = sample()
  const text = (data.turns[0].text = 'Sky and North+Pier heard my friend joined that club three times.')
  const fetch = t.mock.method(globalThis, 'fetch', async () => answer(response()))
  await recap('test', data, { partner: 'Sky', redactions: ['North+Pier', 'never-spoken'] })
  const body = fetch.mock.calls[0].arguments[1].body
  assert.doesNotMatch(body, /Sky|North\+Pier|never-spoken/)
  assert.equal(data.turns[0].text, text)
})
