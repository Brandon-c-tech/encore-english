import test from 'node:test'
import assert from 'node:assert/strict'
import { coach, cue } from '../coach.mjs'
import { makeRedactor } from '../privacy.mjs'

function sample() {
  return {
    apiKey: 'offline-only',
    scene: { goal: '请 Alex 发表看法。', quote: 'private-notes' },
    lesson: { task: '顺着 Alex 的例子追问。', dialog: ['private-script'] },
    record: {
      id: 'private-id',
      focus: 'replay',
      turns: [
        { role: 'system', text: 'private-directive' },
        { role: 'assistant', text: 'Would a book club bring people back?', at: 3000 },
        { role: 'user', text: 'Hey Alex, I think we can try it.', at: 6000 },
        { role: 'assistant', text: 'What would you try first?', at: 12000 },
        { role: 'user', text: 'I want to start small.', at: 17000 },
      ],
    },
  }
}

function review() {
  return {
    strength: '提出先试一次，给讨论留了余地。',
    rewrites: [
      {
        original: 'I think we can try it.',
        why: '把提议说成邀请，方便大家继续聊。',
        casual: 'We could give it a shot.',
        clear: 'I think we could test that idea.',
      },
    ],
    bridge: {
      heard: 'bring people back',
      reply: 'What would make you come back next month?',
      reason: '让对方谈谈下次参加读书会的理由。',
    },
    next: '下一轮先回应对方提到的一个细节。',
  }
}

const response = (data) => Response.json({ choices: [{ message: { content: JSON.stringify(data) } }] })

test('Only minimal de-identified exercise text is sent in strict structured mode', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => response(review()))
  const args = sample()
  assert.deepEqual(await coach(args), review())
  args.record.focus = 'extend'
  await coach(args)
  assert.equal(mock.mock.calls.length, 2)
  for (const [i, call] of mock.mock.calls.entries()) {
    const [url, options] = call.arguments
    assert.equal(url, 'https://api.openai.com/v1/chat/completions')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.Authorization, 'Bearer offline-only')
    assert.ok(options.signal instanceof AbortSignal)
    assert.doesNotMatch(options.body, /private-|offline-only|Alex|3000/)
    const request = JSON.parse(options.body)
    assert.equal(request.store, false)
    assert.equal(request.response_format.type, 'json_schema')
    assert.equal(request.response_format.json_schema.strict, true)
    assert.equal(request.response_format.json_schema.schema.additionalProperties, false)
    const input = JSON.parse(request.messages[1].content)
    assert.equal(input.goal, i ? '顺着对方的例子追问。' : '请对方发表看法。')
    assert.equal(input.turns.length, 4)
    assert.ok(input.turns.every((turn) => Object.keys(turn).sort().join() === 'role,text'))
  }
  assert.equal(args.record.turns[2].text, 'Hey Alex, I think we can try it.')
})

test('Reject fabricated, cross-speaker and stitched excerpts, discard duplicate rewrites', async (t) => {
  let result = review()
  t.mock.method(globalThis, 'fetch', async () => response(result))
  result.bridge.heard = 'I want to start small.'
  await assert.rejects(coach(sample()), /核实/)
  result = review()
  result.rewrites[0].original = 'name'
  await assert.rejects(coach(sample()), /核实/)
  result.rewrites[0].original = 'I think we can try it. I want to start small.'
  await assert.rejects(coach(sample()), /核实/)
  result.rewrites.unshift(review().rewrites[0], review().rewrites[0])
  assert.deepEqual(await coach(sample()), review())
  result.bridge.heard = 'bring people back to the club'
  await assert.rejects(coach(sample()), /核实/)
})

test('Missing key, silent learner or unavailable partner aborts locally', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network request'))
  const args = sample()
  await assert.rejects(coach({ ...args, apiKey: '' }), /API Key/)
  args.record.turns = [{ role: 'user', text: 'Um... uh.' }]
  await assert.rejects(coach(args), /英文回答/)
  args.record.turns = [{ role: 'user', text: 'Sounds good.' }]
  await assert.rejects(coach(args), /搭档/)
  assert.equal(mock.mock.calls.length, 0)
})

test('API and malformed response errors never expose private contents', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response('secret', { status: 401 }))
  await assert.rejects(coach(sample()), /检查 OpenAI API Key/)
  mock.mock.mockImplementation(async () => new Response('secret', { status: 429 }))
  await assert.rejects(coach(sample()), /受限/)
  mock.mock.mockImplementation(async () => {
    throw new Error('secret')
  })
  await assert.rejects(coach(sample()), /检查网络/)
  mock.mock.mockImplementation(async () => {
    throw new DOMException('secret', 'TimeoutError')
  })
  await assert.rejects(coach(sample()), /超时/)
  mock.mock.mockImplementation(async () => Response.json({ choices: [{ message: { content: 'secret' } }] }))
  await assert.rejects(coach(sample()), /不完整/)
})

test('Short answers receive distinct alternatives, excluding cosmetic changes without another request', async (t) => {
  const args = sample()
  const original = 'I enjoyed going to the park. I like the park. It makes me very happy.'
  args.record.turns.push({ role: 'user', text: original })
  const result = review()
  const mock = t.mock.method(globalThis, 'fetch', async () => response(result))
  const casual = 'I’m really happy at the park!'
  const why = '闲聊时先说感受，解释时可把地点和感受连成一句。'
  for (const clear of [casual, 'I AM happy at the park.', "  I'm   very happy at the park. ", original]) {
    result.rewrites = [{ original, casual, clear, why }]
    await assert.rejects(coach(args), /太相似/)
  }
  const distinct = {
    original,
    casual: 'A trip to the park puts me in a great mood.',
    clear: 'I enjoy visiting the park because it makes me happy.',
    why,
  }
  result.rewrites.push(distinct, { ...distinct, original: 'I like the park.' })
  assert.deepEqual((await coach(args)).rewrites, [distinct])
  assert.equal(mock.mock.calls.length, 5)
})

test('pack aliases are literal, longest first, scoped, and work in mixed Chinese and English', () => {
  const pack = { partner: 'Sky', redactions: ['Sky Lane', 'T.A.', '星桥', 'Map+Board', '红叶(西区)'] }
  const redact = makeRedactor(pack)
  assert.equal(
    redact('请SKY来星桥，Sky Lane / T.A. / Tea / Skyline'),
    '请[name]来[name]，[name] / [name] / Tea / Skyline',
  )
  assert.equal(redact('Map+Board 和红叶(西区)'), '[name] 和[name]')
  assert.equal(makeRedactor()('Sky and Alex'), 'Sky and [name]')
})

test('review and hint payloads contain neither pack settings nor listed names', async (t) => {
  const pack = {
    partner: 'Sky',
    redactions: ['Blue+Hat', '星桥', 'unused-alias'],
    background: 'local-background',
  }
  const args = sample()
  args.scene.goal = '请Sky来星桥。'
  args.record.turns[2].text = 'Blue+Hat with Sky. I think we can try it.'
  const mock = t.mock.method(globalThis, 'fetch', async () => response(review()))
  await coach({ ...args, pack })
  mock.mock.mockImplementation(async () =>
    response({ tip: '追问', reply: 'Sounds great!', follow: 'What happened next?' }),
  )
  await cue('test', [{ role: 'assistant', text: 'Sky visited 星桥 with Blue+Hat.' }], pack)
  for (const call of mock.mock.calls) {
    assert.doesNotMatch(call.arguments[1].body, /Sky|Blue\+Hat|星桥|unused-alias|local-background/)
  }
})
