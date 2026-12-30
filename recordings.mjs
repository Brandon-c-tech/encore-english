import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createReadStream, existsSync } from 'node:fs'
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { PcmArchive, pcmPartLimit } from './pcm.mjs'

const base = '/api/recordings'
const detailFields = ['fragments', 'log', 'training']
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const mime = /^audio\/(webm|mp4)(?:[ \t]*;[ \t]*codecs[ \t]*=[ \t]*(?:"[a-z0-9_.-]+"|[a-z0-9_.-]+))?$/i
const partName = (index) => index + '.part'
const missing = '找不到这次练习的录音。'
const ffmpeg = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find(existsSync)
const isMp4 = (row) => /^audio\/mp4/i.test(row.data.mimeType)
const filename = (row) => (isMp4(row) ? 'session.m4a' : 'session.webm')

function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

async function body(req, type, limit) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== type)
    fail(415, '请求内容类型应为 ' + type)
  if (Number(req.headers['content-length']) > limit) fail(413, '请求内容过大。')
  const buffers = []
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > limit) fail(413, '请求内容过大。')
    buffers.push(chunk)
  }
  if (!length) fail(400, '请求内容为空。')
  return Buffer.concat(buffers, length)
}

async function metadata(req, id) {
  const raw = await body(req, 'application/json', 8 * 1024 * 1024)
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    fail(400, '无法解析 JSON。')
  }
  if (
    data?.id !== id ||
    typeof data.sceneId !== 'string' ||
    typeof data.sceneTitle !== 'string' ||
    !['live', 'guided'].includes(data.mode) ||
    !['recording', 'interrupted', 'complete'].includes(data.status) ||
    typeof data.mimeType !== 'string' ||
    !mime.test(data.mimeType) ||
    !Array.isArray(data.turns) ||
    typeof data.startedAt !== 'string' ||
    !Number.isFinite(Date.parse(data.startedAt)) ||
    !Number.isFinite(data.durationMs) ||
    data.durationMs < 0
  )
    fail(400, '录音信息不完整或格式错误。')
  return data
}

// Publish a file only after its contents have been flushed. Interrupted writes
// leave an unreferenced temp file, never a partial audio chunk or JSON file.
async function atomicWrite(path, contents) {
  const tmp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, contents, { flag: 'wx', mode: 0o600, flush: true })
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

function track(row, index, size) {
  if (row.sizes.has(index)) return
  row.sizes.set(index, size)
  row.bytes += size
  while (row.sizes.has(row.contiguousChunks)) {
    row.contiguousBytes += row.sizes.get(row.contiguousChunks++)
  }
}

function counts(row) {
  return {
    bytes: row.bytes,
    chunkCount: row.sizes.size,
    contiguousChunks: row.contiguousChunks,
    contiguousBytes: row.contiguousBytes,
    finalized: Boolean(row.finalSize),
    finalizedFile: row.finalSize ? filename(row) : null,
  }
}

const describe = (row) => ({
  ...row.data,
  ...counts(row),
  ...(row.data.capture?.sampleRate && { pcm: row.pcm.stats() }),
})

function summary(row) {
  const data = describe(row)
  for (const key of detailFields) delete data[key]
  return data
}

async function load(dir) {
  const row = { dir, sizes: new Map(), bytes: 0, contiguousChunks: 0, contiguousBytes: 0 }
  row.pcm = new PcmArchive(dir, atomicWrite)
  try {
    if (!(await lstat(dir)).isDirectory()) fail(404, missing)
    const path = join(dir, 'meta.json')
    if (!(await lstat(path)).isFile()) fail(404, missing)
    row.data = JSON.parse(await readFile(path, 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return row
    throw err
  }
  const entries = await readdir(dir)
  const files = entries.filter((name) => /^(0|[1-9]\d{0,5})\.part$/.test(name))
  await Promise.all(
    files.map(async (name) => {
      const file = await lstat(join(dir, name))
      if (file.isFile() && file.size) track(row, parseInt(name, 10), file.size)
    }),
  )
  if (entries.includes(filename(row))) {
    const file = await lstat(join(dir, filename(row)))
    if (file.isFile()) row.finalSize = file.size
  }
  await row.pcm.load(entries, row.data)
  return row
}

async function* readParts(row, first, last) {
  let offset = 0
  for (let i = 0; offset <= last; i++) {
    const length = row.sizes.get(i)
    if (offset + length > first) {
      yield* createReadStream(join(row.dir, partName(i)), {
        start: Math.max(0, first - offset),
        end: Math.min(length - 1, last - offset),
      })
    }
    offset += length
  }
}

// Chrome emits streaming WebM without a duration or cue index. Remux on a
// seekable local output without re-encoding. All original parts remain intact.
async function finalize(row) {
  if (!ffmpeg || !row.contiguousBytes || row.data.status === 'recording' || row.finalSize || row.attempted)
    return
  row.attempted = true
  const target = join(row.dir, filename(row))
  const tmp = target + '.' + randomUUID() + '.tmp'
  const mp4 = isMp4(row)
  try {
    const child = spawn(
      ffmpeg,
      [
        '-nostdin',
        '-v',
        'error',
        '-n',
        '-protocol_whitelist',
        'pipe',
        '-f',
        mp4 ? 'mp4' : 'webm',
        ...(mp4 ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []),
        '-i',
        'pipe:0',
        '-map',
        '0:a:0',
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        '-c',
        'copy',
        ...(mp4 ? ['-movflags', '+faststart'] : []),
        '-f',
        mp4 ? 'ipod' : 'webm',
        tmp,
      ],
      { stdio: ['pipe', 'ignore', 'ignore'], env: { LANG: 'C' }, timeout: 6000, killSignal: 'SIGKILL' },
    )
    const done = new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    const [exit, piped] = await Promise.allSettled([
      done,
      pipeline(readParts(row, 0, row.contiguousBytes - 1), child.stdin),
    ])
    if (exit.status !== 'fulfilled' || exit.value !== 0 || piped.status !== 'fulfilled') return
    const file = await lstat(tmp)
    if (!file.isFile() || !file.size) return
    await chmod(tmp, 0o600)
    await rename(tmp, target)
    row.finalSize = file.size
  } catch {
    // An unavailable muxer or an incomplete last packet must not lose audio.
  } finally {
    await rm(tmp, { force: true }).catch(() => {})
  }
}

function parseRange(range, length) {
  if (!range) return [0, length - 1]
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range)
  if (!match || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, length - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), length - 1) : length - 1
  return start <= end ? [start, end] : null
}

// Stream exactly the contiguous prefix available at request time. Seeking
// across chunk boundaries must not introduce gaps or include later uploads.
async function play(req, res, url, row) {
  const size = row.finalSize || row.contiguousBytes
  if (!size) fail(404, '还没有可播放的录音片段。')
  const range = parseRange(req.headers.range, size)
  res.setHeader('Accept-Ranges', 'bytes')
  if (!range) {
    res.setHeader('Content-Range', 'bytes */' + size)
    fail(416, '所选位置超出录音长度。')
  }
  const [first, last] = range
  const mp4 = isMp4(row)
  res.setHeader('Content-Type', mp4 ? 'audio/mp4' : 'audio/webm')
  res.setHeader('Content-Length', last - first + 1)
  if (url.searchParams.get('download') === '1') {
    const filename = 'Encore-' + row.data.id + (mp4 ? '.m4a' : '.webm')
    res.setHeader('Content-Disposition', 'attachment; filename="' + filename + '"')
  }
  if (req.headers.range) {
    res.statusCode = 206
    res.setHeader('Content-Range', 'bytes ' + first + '-' + last + '/' + size)
  }
  if (req.method === 'HEAD') return res.end()
  const audio = row.finalSize
    ? createReadStream(join(row.dir, filename(row)), { start: first, end: last })
    : readParts(row, first, last)
  await pipeline(audio, res)
}

export function createRecordingHandler(rootDir) {
  const cache = new Map()
  const writes = new Map()

  async function get(id, allowNew = false) {
    if (!cache.has(id)) cache.set(id, load(join(rootDir, id)))
    const loading = cache.get(id)
    try {
      const row = await loading
      if (!allowNew && !row.data) fail(404, missing)
      return row
    } catch (err) {
      if (cache.get(id) === loading) cache.delete(id)
      throw err
    }
  }

  // Synchronize changes to a single session's manifest, including DELETE.
  // Request bodies, other sessions and playback remain independent.
  async function change(id, fn) {
    const job = (writes.get(id) || Promise.resolve()).then(fn, fn)
    writes.set(id, job)
    try {
      return await job
    } finally {
      if (writes.get(id) === job) writes.delete(id)
    }
  }

  async function handle(req, res, url) {
    const { method } = req
    const [, , , id, resource, index, extra] = url.pathname.split('/')
    function allow(...methods) {
      if (!methods.includes(method)) {
        res.setHeader('Allow', methods.join(', '))
        fail(405, '请求方法不支持。')
      }
    }
    if (id === undefined || (id === '' && resource === undefined)) {
      allow('GET')
      const entries = await readdir(rootDir, { withFileTypes: true }).catch((err) => {
        if (err.code === 'ENOENT') return []
        throw err
      })
      const rows = await Promise.all(
        entries
          .filter((e) => e.isDirectory() && uuid.test(e.name))
          .map((e) =>
            get(e.name)
              .then(summary)
              .catch((err) => {
                if (err.status !== 404) throw err
              }),
          ),
      )
      return json(
        res,
        rows.filter(Boolean).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)),
      )
    }
    if (!uuid.test(id) || extra !== undefined) fail(404, missing)
    if (resource === undefined) {
      allow('GET', 'PUT', 'DELETE')
      if (method === 'GET') return json(res, describe(await get(id)))
      if (method === 'DELETE') {
        await change(id, async () => {
          const row = await get(id)
          await rm(row.dir, { recursive: true })
          cache.delete(id)
        })
        return json(res, { ok: true })
      }
      const data = await metadata(req, id)
      const saved = await change(id, async () => {
        const dir = join(rootDir, id)
        await mkdir(dir, { recursive: true, mode: 0o700 })
        const row = await get(id, true)
        if (row.data && row.bytes && row.data.mimeType.split(';')[0] !== data.mimeType.split(';')[0])
          fail(409, '已有录音的音频格式不能更改。')
        row.pcm.prepare(data, row.data)
        // Notes and reviews can originate from a compact list entry.
        for (const key of detailFields)
          if (data[key] == null && row.data?.[key] !== undefined) data[key] = row.data[key]
        await atomicWrite(join(dir, 'meta.json'), JSON.stringify(data))
        row.data = data
        cache.set(id, Promise.resolve(row))
        await Promise.all([finalize(row), row.pcm.finish(data)])
        return describe(row)
      })
      return json(res, saved)
    }
    if (resource === 'pcm' && /^(0|[1-9]\d{0,5})$/.test(index)) {
      allow('PUT')
      const bytes = await body(req, 'application/octet-stream', pcmPartLimit)
      const pcm = await change(id, async () => {
        const row = await get(id)
        return row.pcm.put(+index, bytes, row.data)
      })
      return json(res, { ok: true, pcm })
    }
    if (resource === 'chunks' && /^(0|[1-9]\d{0,5})$/.test(index)) {
      allow('PUT')
      const bytes = await body(req, 'application/octet-stream', 16 * 1024 * 1024)
      const saved = await change(id, async () => {
        const row = await get(id)
        const path = join(row.dir, partName(index))
        if (row.sizes.has(+index)) {
          if (row.sizes.get(+index) !== bytes.length || !(await readFile(path)).equals(bytes))
            fail(409, '此编号已保存了不同的录音片段。')
        } else {
          if (row.finalSize) {
            await rm(join(row.dir, filename(row)), { force: true })
            row.finalSize = 0
          }
          row.attempted = false
          await atomicWrite(path, bytes)
          track(row, +index, bytes.length)
        }
        return counts(row)
      })
      return json(res, { ok: true, ...saved })
    }
    if (resource === 'audio' && index === undefined) {
      allow('GET', 'HEAD')
      const row = await get(id)
      // Also upgrade completed recordings from previous builds on first play.
      if (!row.finalSize && row.data.status !== 'recording')
        await change(id, async () => finalize(await get(id)))
      return play(req, res, url, row)
    }
    fail(404, missing)
  }

  const handler = async (req, res, url) => {
    if (url.pathname !== base && !url.pathname.startsWith(base + '/')) return false
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    try {
      await handle(req, res, url)
    } catch (err) {
      req.resume()
      if (res.headersSent || res.destroyed) res.destroy()
      else if (err.status) json(res, { error: err.message }, err.status)
      else if (err.code === 'ENOSPC') json(res, { error: '本机磁盘空间不足。' }, 507)
      else json(res, { error: '无法读写本地录音，请检查文件夹权限和磁盘空间。' }, 500)
    }
    return true
  }

  // Merge into an existing recording, serialized with DELETE. A late review must
  // never recreate a recording a user removed in another tab.
  handler.lookup = async (id) => describe(await get(id))
  handler.storeRecap = (id, recap) =>
    change(id, async () => {
      const row = await get(id)
      const data = { ...row.data, recap }
      await atomicWrite(join(row.dir, 'meta.json'), JSON.stringify(data))
      row.data = data
    })
  return handler
}
