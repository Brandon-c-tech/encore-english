import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, stat, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRecordingHandler } from '../recordings.mjs'

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'encore-test-'))
  let handler = createRecordingHandler(dir)
  const server = createServer(async (req, res) => {
    if (!(await handler(req, res, new URL(req.url, 'http://localhost')))) {
      res.writeHead(418).end()
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  const origin = 'http://127.0.0.1:' + server.address().port + '/api/recordings'
  const request = (path, options) => fetch(origin + path, options)
  const save = (data) =>
    request('/' + data.id, {
      method: 'PUT',
      headers: { 'content-type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(data),
    })
  const chunk = (id, index, content, type = 'chunks') =>
    request('/' + id + '/' + type + '/' + index, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: content,
    })
  return {
    dir,
    request,
    save,
    chunk,
    pcm: (id, index, bytes) => chunk(id, index, bytes, 'pcm'),
    restart() {
      handler = createRecordingHandler(dir)
    },
  }
}

function session() {
  return {
    id: randomUUID(),
    sceneId: 'interview',
    sceneTitle: '测试',
    startedAt: new Date().toISOString(),
    durationMs: 0,
    status: 'recording',
    turns: [],
    mode: 'live',
    mimeType: 'audio/webm;codecs=opus',
  }
}

test('Out-of-order parts, crash recovery, and idempotent writes', async (t) => {
  const { request, save, chunk, restart } = await setup(t)
  const data = session()
  const { id } = data
  const audio = '/' + id + '/audio'
  assert.deepEqual(await (await request('')).json(), [])
  assert.equal((await chunk(id, 0, 'a')).status, 404)
  assert.equal((await (await save(data)).json()).bytes, 0)
  assert.equal((await (await chunk(id, 2, 'ccc')).json()).contiguousChunks, 0)
  assert.equal((await request(audio)).status, 404)
  assert.equal((await chunk(id, 0, 'a')).status, 200)
  restart()
  assert.equal(await (await request(audio)).text(), 'a')
  const uploads = await Promise.all([chunk(id, 1, 'bb'), chunk(id, 1, 'bb'), chunk(id, 3, 'dddd')])
  assert.ok(uploads.every((r) => r.status === 200))
  assert.equal((await chunk(id, 1, 'qq')).status, 409)
  assert.equal((await save({ ...data, mimeType: 'audio/mp4' })).status, 409)
  const updated = { ...data, durationMs: 3100, status: 'complete', turns: ['hi'], notes: '笔记', bytes: 0 }
  const stats = {
    finalized: false,
    finalizedFile: null,
    bytes: 10,
    contiguousBytes: 10,
    chunkCount: 4,
    contiguousChunks: 4,
  }
  assert.deepEqual(await (await save(updated)).json(), { ...updated, ...stats })
  restart()
  assert.deepEqual(await (await request('/' + id)).json(), { ...updated, ...stats })
  assert.equal(await (await request(audio)).text(), 'abbcccdddd')
})

test('Seeking across parts, suffix request, download, metadata order and delete', async (t) => {
  const { request, save, chunk, restart } = await setup(t)
  const early = { ...session(), startedAt: '2023-01-01T00:00:00Z', mode: 'guided' }
  const later = { ...session(), mimeType: 'audio/mp4; codecs="mp4a.40.2"' }
  const path = '/' + later.id
  await Promise.all([save(early), save(later)])
  await Promise.all(['123', '4567', '89'].map((bytes, i) => chunk(later.id, i, bytes)))
  restart()
  const rows = await (await request('')).json()
  assert.deepEqual(
    rows.map((row) => row.id),
    [later.id, early.id],
  )
  const head = await request(path + '/audio?download=1', { method: 'HEAD' })
  assert.equal(head.headers.get('content-type'), 'audio/mp4')
  assert.equal(head.headers.get('content-length'), '9')
  assert.match(head.headers.get('content-disposition'), /attachment;.*\.m4a"/)
  const range = (value) => request(path + '/audio', { headers: { range: 'bytes=' + value } })
  const cross = await range('2-7')
  assert.equal(cross.status, 206)
  assert.equal(cross.headers.get('content-range'), 'bytes 2-7/9')
  assert.equal(await cross.text(), '345678')
  assert.equal(await (await range('-2')).text(), '89')
  assert.equal(await (await range('5-')).text(), '6789')
  assert.equal(await (await range('2-90')).text(), '3456789')
  const bad = await range('9-')
  assert.equal(bad.status, 416)
  assert.equal(bad.headers.get('content-range'), 'bytes */9')
  assert.equal((await request(path, { method: 'DELETE' })).status, 200)
  assert.equal((await request(path + '/audio')).status, 404)
  restart()
  assert.deepEqual(
    (await (await request('')).json()).map((row) => row.id),
    [early.id],
  )
})

test('Invalid routes, methods, payload sizes and content types fail closed', async (t) => {
  const { request, save, chunk } = await setup(t)
  const data = session()
  assert.equal((await request('-other')).status, 418)
  assert.equal((await request('/%2Fetc%2Fpasswd')).status, 404)
  assert.equal((await request('', { method: 'POST' })).status, 405)
  assert.equal((await request('/' + data.id, { method: 'PUT', body: '{}' })).status, 415)
  assert.equal((await save({ ...data, mimeType: 'text/html' })).status, 400)
  assert.equal((await save({ ...data, mimeType: 'audio/mp4\r\nx-bad: 1' })).status, 400)
  assert.equal((await save({ ...data, notes: 'x'.repeat(8 * 1024 * 1024) })).status, 413)
  assert.equal((await save(data)).status, 200)
  assert.equal((await chunk(data.id, '-1', 'a')).status, 404)
  assert.equal((await chunk(data.id, 1, '')).status, 400)
})

const bin = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].find(
  (dir) => existsSync(join(dir, 'ffmpeg')) && existsSync(join(dir, 'ffprobe')),
)
for (const mp4 of [false, true]) {
  const format = mp4 ? 'mp4' : 'webm'
  test(
    'Finalize streaming ' + format + ' with duration, preserve parts and serve indexed file',
    { skip: !bin },
    async (t) => {
      const { dir, request, save, chunk, restart } = await setup(t)
      const data = { ...session(), mimeType: 'audio/' + format }
      const raw = execFileSync(join(bin, 'ffmpeg'), [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=420:duration=1.5',
        '-c:a',
        mp4 ? 'aac' : 'libopus',
        ...(mp4 ? ['-movflags', 'frag_keyframe+empty_moov'] : []),
        '-f',
        format,
        'pipe:1',
      ])
      const { id } = data
      await save(data)
      const pieces = [raw.subarray(0, 3200), raw.subarray(3200)]
      await Promise.all(pieces.map((part, i) => chunk(id, i, part)))
      const completed = { ...data, status: mp4 ? 'interrupted' : 'complete', durationMs: 1500 }
      const meta = await (await save(completed)).json()
      assert.equal(meta.finalized, true)
      assert.equal(meta.finalizedFile, mp4 ? 'session.m4a' : 'session.webm')
      assert.equal(meta.chunkCount, 2)
      assert.equal(meta.bytes, raw.length)
      const path = join(dir, id, meta.finalizedFile)
      const duration = execFileSync(
        join(bin, 'ffprobe'),
        [
          '-v',
          'quiet',
          '-show_entries',
          'format=duration',
          '-of',
          'default=noprint_wrappers=1:nokey=1',
          path,
        ],
        { encoding: 'utf8' },
      )
      assert.ok(+duration > 1.4 && +duration < 1.7)
      const finalized = await readFile(path)
      assert.deepEqual(await readFile(join(dir, id, '0.part')), pieces[0])
      assert.deepEqual(await readFile(join(dir, id, '1.part')), pieces[1])
      const ino = (await stat(path)).ino
      restart()
      await save(completed)
      assert.equal((await stat(path)).ino, ino)
      const audio = '/' + id + '/audio'
      assert.deepEqual(Buffer.from(await (await request(audio + '?download=1')).arrayBuffer()), finalized)
      const part = await request(audio, { headers: { Range: 'bytes=75-175' } })
      assert.equal(part.status, 206)
      assert.equal(part.headers.get('content-range'), 'bytes 75-175/' + finalized.length)
      assert.deepEqual(Buffer.from(await part.arrayBuffer()), finalized.subarray(75, 176))
      await rm(path)
      restart()
      await request(audio, { method: 'HEAD' })
      assert.ok((await stat(path)).size > 0)
    },
  )
}

test('Raw tracks stay sample-aligned across reordered, duplicate, late and short PCM chunks', async (t) => {
  const { dir, save, pcm, request, restart } = await setup(t)
  const sampleRate = 48000
  const data = { ...session(), capture: { sampleRate, chunks: 0, frames: 0 } }
  const { id } = data
  const folder = join(dir, id)
  const frames = sampleRate + 29
  const raw = Buffer.alloc(frames * 4)
  for (let i = 0; i < frames; i++) {
    raw.writeInt16LE(i - 32768, 4 * i)
    raw.writeInt16LE(32767 - i, 4 * i + 2)
  }
  const first = raw.subarray(0, sampleRate * 4)
  const last = raw.subarray(first.length)
  assert.equal((await save(data)).status, 200)
  const late = await Promise.all([pcm(id, 1, last), pcm(id, 1, last)])
  for (const r of late) assert.deepEqual((await r.json()).pcm, { frames: 29, chunks: 1, finalized: false })
  assert.equal((await pcm(id, 1, Buffer.alloc(last.length))).status, 409)
  restart()
  const done = { ...data, status: 'complete', capture: { sampleRate, chunks: 2, frames } }
  assert.deepEqual((await (await save(done)).json()).pcm, { frames: 29, chunks: 1, finalized: false })
  assert.equal((await pcm(id, 2, last)).status, 409)
  const expected = { frames, chunks: 2, finalized: true }
  const saved = await Promise.all([pcm(id, 0, first), pcm(id, 0, first)])
  for (const r of saved) assert.deepEqual((await r.json()).pcm, expected)
  const names = (await readdir(folder)).sort()
  assert.deepEqual(names, ['meta.json', 'mic.wav', 'partner.wav', 'pcm-index.json'])
  for (const [channel, name] of ['mic.wav', 'partner.wav'].entries()) {
    const wav = await readFile(join(folder, name))
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
    assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ')
    assert.equal(wav.readUInt32LE(4), wav.length - 8)
    assert.equal(wav.readUInt16LE(20), 1)
    assert.equal(wav.readUInt16LE(22), 1)
    assert.equal(wav.readUInt32LE(24), sampleRate)
    assert.equal(wav.readUInt16LE(34), 16)
    assert.equal(wav.readUInt32LE(40), frames * 2)
    assert.equal(wav.length, 44 + frames * 2)
    for (let i = 0; i < frames; i++)
      assert.equal(wav.readInt16LE(44 + i * 2), raw.readInt16LE(i * 4 + channel * 2))
  }
  restart()
  assert.deepEqual((await (await request('/' + id)).json()).pcm, expected)
  assert.equal((await pcm(id, 1, last)).status, 200)
  assert.equal((await pcm(id, 1, Buffer.alloc(last.length))).status, 409)
  assert.equal((await save({ ...done, capture: { ...done.capture, frames: frames + 1 } })).status, 409)
  assert.equal((await save({ ...done, capture: { ...done.capture, sampleRate: 44100 } })).status, 409)
  assert.equal((await save(data)).status, 409)
  assert.equal((await request('/' + id, { method: 'DELETE' })).status, 200)
  assert.equal((await pcm(id, 0, first)).status, 404)
  assert.ok(!existsSync(folder))
})

test('Failed two-track publication preserves source PCM and mixed playback, then recovers after restart', async (t) => {
  const { dir, save, chunk, pcm, request, restart } = await setup(t)
  const data = { ...session(), capture: { sampleRate: 44100 } }
  const { id } = data
  const folder = join(dir, id)
  const raw = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])
  await save(data)
  await Promise.all([chunk(id, 0, 'mixed'), pcm(id, 0, raw)])
  const blocked = join(folder, 'partner.wav')
  await mkdir(blocked)
  const done = { ...data, status: 'interrupted', capture: { ...data.capture, chunks: 1, frames: 2 } }
  assert.deepEqual((await (await save(done)).json()).pcm, { frames: 2, chunks: 1, finalized: false })
  assert.equal(await (await request('/' + id + '/audio')).text(), 'mixed')
  assert.deepEqual(await readFile(join(folder, 'pcm-0.part')), raw)
  assert.ok(!existsSync(join(folder, 'pcm-index.json')))
  await rm(blocked, { recursive: true })
  const tmp = join(folder, 'mic.wav.' + randomUUID() + '.tmp')
  await writeFile(tmp, 'stale')
  restart()
  const restored = await (await request('/' + id)).json()
  assert.deepEqual(restored.pcm, { frames: 2, chunks: 1, finalized: true })
  assert.equal(restored.status, 'interrupted')
  assert.deepEqual((await readFile(join(folder, 'mic.wav'))).subarray(44), Buffer.from([1, 2, 5, 6]))
  assert.deepEqual((await readFile(join(folder, 'partner.wav'))).subarray(44), Buffer.from([3, 4, 7, 8]))
  assert.ok(!existsSync(tmp))
  assert.ok(!existsSync(join(folder, 'pcm-0.part')))
  assert.equal(await (await request('/' + id + '/audio')).text(), 'mixed')
})

test('Compact listing and later review edits preserve training, fragments, logs and capture metadata', async (t) => {
  const { dir, request, save, pcm, restart } = await setup(t)
  const data = { ...session(), capture: { sampleRate: 24000 } }
  const details = {
    training: { aim: 'Ask a follow-up' },
    fragments: [{ text: 'How so?' }],
    log: ['x'.repeat(2 * 1024 * 1024)],
  }
  assert.equal((await save({ ...data, ...details })).status, 200)
  await pcm(data.id, 0, Buffer.alloc(4))
  restart()
  const [summary] = await (await request('')).json()
  for (const key of Object.keys(details)) assert.equal(summary[key], undefined)
  assert.equal(summary.pcm.frames, 1)
  delete summary.capture
  assert.equal((await save({ ...summary, notes: 'practice', pcm: { finalized: true } })).status, 200)
  restart()
  const full = await (await request('/' + data.id)).json()
  assert.deepEqual(full.pcm, { frames: 1, chunks: 1, finalized: false })
  assert.deepEqual(full.capture, data.capture)
  assert.equal(full.notes, 'practice')
  for (const key of Object.keys(details)) assert.deepEqual(full[key], details[key])
  assert.ok(!Object.hasOwn(JSON.parse(await readFile(join(dir, data.id, 'meta.json'))), 'pcm'))
})

test('Validate PCM bounds and retain regular audio if raw capture is unavailable', async (t) => {
  const { request, save, chunk, pcm } = await setup(t)
  const data = session()
  const { id } = data
  for (const capture of [null, {}, { sampleRate: 0 }, { sampleRate: 48000, frames: 2 ** 31, chunks: 1 }])
    assert.equal((await save({ ...data, capture })).status, 400)
  const unavailable = { ...data, capture: { version: 1, status: 'unavailable', error: 'No AudioWorklet' } }
  assert.equal((await save(unavailable)).status, 200)
  assert.equal((await pcm(id, 0, Buffer.alloc(4))).status, 409)
  assert.equal((await chunk(id, 0, 'mixed')).status, 200)
  const saved = await (await save({ ...unavailable, status: 'complete' })).json()
  assert.equal(saved.pcm, undefined)
  assert.equal(await (await request('/' + id + '/audio')).text(), 'mixed')
  const second = { ...session(), capture: { sampleRate: 48000 } }
  assert.equal((await save(second)).status, 200)
  assert.equal((await pcm(second.id, 0, Buffer.alloc(3))).status, 400)
  assert.equal((await pcm(second.id, -1, Buffer.alloc(4))).status, 404)
  assert.equal((await pcm(second.id, 0, Buffer.alloc(4 * 1024 * 1024 + 4))).status, 413)
})
