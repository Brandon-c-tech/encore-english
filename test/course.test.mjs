import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { sessionFor } from '../session.mjs'
import { cue } from '../coach.mjs'

const get = async (name) =>
  JSON.parse(await readFile(new URL('../packs/demo/' + name + '.json', import.meta.url), 'utf8'))
const [scenes, lessons, phrases] = await Promise.all(['scenes', 'lessons', 'phrases'].map(get))

test('All timed scenes have playable question, phrase, example and extension tracks', async () => {
  const required = []
  assert.equal(scenes.length, 4)
  let last = '00:00'
  for (const s of scenes) {
    assert.equal(s.start, last)
    last = s.end
    const lesson = lessons[s.id]
    assert.equal(s.turns.length, 3)
    assert.equal(lesson.dialog.length, 6)
    assert.equal(lesson.moves.length, 3)
    assert.equal(phrases[s.id].length, 2)
    const suffixes = ['extra', 'rewrite']
    s.turns.forEach((t, i) => suffixes.push(i, 'answer-' + i, 'example-' + i))
    lesson.dialog.forEach((t, i) => suffixes.push('dialog-' + i))
    phrases[s.id].forEach((p, i) => {
      assert.ok(p.time >= s.start && p.time < s.end)
      assert.equal(new Set([p.casual, p.clear, p.warm]).size, 3)
      for (const k of ['casual', 'clear', 'warm']) suffixes.push('phrase-' + i + '-' + k)
    })
    for (const suffix of suffixes) required.push(s.id + '-' + suffix + '.mp3')
  }
  assert.equal(last, '11:30')
  assert.deepEqual(
    (await readdir(new URL('../packs/demo/voice/', import.meta.url)))
      .filter((f) => f.endsWith('.mp3'))
      .sort(),
    required.sort(),
  )
})

test('Live roleplay instructions use the selected opening and omit source excerpts', () => {
  for (const scene of scenes)
    for (const focus of ['extend', 'replay']) {
      const lesson = lessons[scene.id]
      const { instructions } = sessionFor(scene, lesson, 'test', { focus })
      assert.ok(instructions.endsWith(focus === 'extend' ? lesson.dialog[0] : scene.turns[0].question))
      assert.ok(!instructions.includes(scene.quote))
      assert.ok(!instructions.includes('https://'))
      for (const phrase of phrases[scene.id]) assert.ok(!instructions.includes(phrase.original))
    }
})

test('Hints only use up to five recent utterances and remove known names', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { messages, store } = JSON.parse(options.body)
    const input = JSON.parse(messages[1].content)
    assert.equal(input.length, 5)
    assert.equal(store, false)
    assert.doesNotMatch(options.body, /early-utterance|Alex|secret-value/)
    const payload = { tip: '问具体经历', reply: 'That sounds fun.', follow: 'How did you get into it?' }
    return Response.json({ choices: [{ message: { content: JSON.stringify(payload) } }] })
  })
  await assert.rejects(cue('test', [{ role: 'user', text: 'Hello' }]), /请等/)
  const turns = [
    'early-utterance',
    'Hey Alex',
    'How is it going?',
    'I ran a race.',
    'Did you enjoy it?',
    'I loved it!',
  ].map((text, i) => ({ role: i % 2 ? 'assistant' : 'user', text, meta: 'secret-value' }))
  const result = await cue('test', turns)
  assert.match(result.follow, /How/)
  assert.equal(mock.mock.callCount(), 1)
})
