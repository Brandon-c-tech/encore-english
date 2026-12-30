import { hash, randomUUID } from 'node:crypto'
import { lstat, open, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

const framesLimit = Math.floor((0xffffffff - 36) / 2) // mono, signed 16-bit RIFF
export const pcmPartLimit = 4 * 1024 * 1024
const part = (index) => 'pcm-' + index + '.part'
const tracks = ['mic.wav', 'partner.wav']
const manifest = 'pcm-index.json'

function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

function header(sampleRate, frames) {
  const wav = Buffer.alloc(44)
  wav.write('RIFF')
  wav.writeUInt32LE(36 + 2 * frames, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20) // PCM
  wav.writeUInt16LE(1, 22) // mono
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(2 * sampleRate, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(2 * frames, 40)
  return wav
}

// Deinterleave the original sample bytes. No resampling, silence removal,
// normalization or mixing. Each output has the exact same time origin.
function split(bytes) {
  const mic = Buffer.allocUnsafe(bytes.length / 2)
  const partner = Buffer.allocUnsafe(bytes.length / 2)
  for (let i = 0, j = 0; i < bytes.length; i += 4, j += 2) {
    mic[j] = bytes[i]
    mic[j + 1] = bytes[i + 1]
    partner[j] = bytes[i + 2]
    partner[j + 1] = bytes[i + 3]
  }
  return [mic, partner]
}

// Mutations run under the parent recording's per-session lock. Only the
// small index of SHA-256 checksums survives beside the two completed WAVs,
// so a retried PUT can still be compared after removing its source part.
export class PcmArchive {
  constructor(dir, atomicWrite) {
    this.dir = dir
    this.atomicWrite = atomicWrite
    this.parts = new Map()
    this.frames = 0
    this.lastIndex = -1
  }

  stats() {
    return {
      frames: this.frames,
      chunks: this.checksums?.length ?? this.parts.size,
      finalized: !!this.checksums,
    }
  }

  prepare(data, previous) {
    delete data.pcm // computed on read, never trust a value echoed by the UI
    const old = previous?.capture
    if (old && data.capture === undefined) data.capture = old
    if (old?.sampleRate && data.capture && typeof data.capture === 'object')
      data.capture = { ...old, ...data.capture }
    const c = data.capture
    if (c === undefined) return
    const { sampleRate, frames = 0, chunks = 0 } = c ?? {}
    if (c?.status === 'unavailable' && sampleRate === undefined && frames === 0 && chunks === 0) return
    if (
      !Number.isInteger(sampleRate) ||
      sampleRate < 8000 ||
      sampleRate > 192000 ||
      !Number.isInteger(chunks) ||
      chunks < 0 ||
      chunks > 1_000_000 ||
      !Number.isInteger(frames) ||
      frames < chunks ||
      frames > framesLimit ||
      (frames > 0 && !chunks)
    )
      fail(400, '原始录音采样率、帧数或分片数不正确。')
    if (old?.sampleRate && sampleRate !== old.sampleRate) fail(409, '已有录音的采样率不能更改。')
    if (old && previous.status !== 'recording' && data.status === 'recording')
      fail(409, '已结束的录音不能重新开始。')
    if (this.checksums && (frames !== this.frames || chunks !== this.checksums.length))
      fail(409, '已归档的原始录音长度不能更改。')
  }

  track(index, size) {
    this.frames += size / 4
    this.parts.set(index, size)
    this.lastIndex = Math.max(index, this.lastIndex)
  }

  async load(entries, data) {
    if (!data.capture?.sampleRate) return
    const paths = entries.filter((name) => /^pcm-(0|[1-9]\d{0,5})\.part$/.test(name))
    // A crash may leave a partially written export as large as the session.
    const temps = entries.filter((name) =>
      /^(?:(?:mic|partner)\.wav|pcm-index\.json|pcm-\d+\.part)\.[a-f0-9-]{36}\.tmp$/.test(name),
    )
    await this.clean(temps)
    if (entries.includes(manifest)) {
      const { sampleRate, frames, chunks } = data.capture
      const index = await readFile(join(this.dir, manifest), 'utf8')
        .then(JSON.parse)
        .catch(() => null)
      const files = await Promise.all(tracks.map((name) => lstat(join(this.dir, name)).catch(() => null)))
      if (
        index?.sampleRate === sampleRate &&
        index.frames === frames &&
        Array.isArray(index.checksums) &&
        index.checksums.length === chunks &&
        files.every((file) => file?.isFile() && file.size === 44 + 2 * frames)
      ) {
        this.frames = frames
        this.checksums = index.checksums
        await this.clean(paths)
        return
      }
    }
    await Promise.all(
      paths.map(async (name) => {
        const file = await lstat(join(this.dir, name))
        if (file.isFile() && file.size && file.size % 4 === 0 && file.size <= pcmPartLimit)
          this.track(parseInt(name.slice(4), 10), file.size)
      }),
    )
    await this.finish(data)
  }

  async put(index, bytes, data) {
    if (!data.capture?.sampleRate) fail(409, '请先登记原始录音的采样率。')
    if (bytes.length % 4) fail(400, '双声道 PCM 片段必须包含完整的帧。')
    const path = join(this.dir, part(index))
    if (this.checksums || this.parts.has(index)) {
      const matches = this.checksums
        ? this.checksums[index] === hash('sha256', bytes)
        : this.parts.get(index) === bytes.length && (await readFile(path)).equals(bytes)
      if (!matches) fail(409, '原始录音片段与已保存的数据不符。')
    } else {
      const frames = this.frames + bytes.length / 4
      if (frames > framesLimit) fail(413, '录音长度超过 WAV 文件限制。')
      const c = data.capture
      if (data.status !== 'recording' && c.chunks && (index >= c.chunks || frames > c.frames))
        fail(409, '超出原始录音的已声明长度。')
      await this.atomicWrite(path, bytes)
      this.track(index, bytes.length)
    }
    await this.finish(data)
    return this.stats()
  }

  async clean(names) {
    await Promise.all(names.map((name) => rm(join(this.dir, name), { force: true }).catch(() => {})))
  }

  async finish(data) {
    if (!data.capture?.sampleRate || data.status === 'recording' || this.checksums) return
    const { sampleRate, frames, chunks } = data.capture
    if (!chunks || chunks !== this.parts.size || frames !== this.frames || this.lastIndex !== chunks - 1)
      return
    const temps = tracks.map((name) => name + '.' + randomUUID() + '.tmp')
    const handles = []
    const checksums = []
    try {
      for (const name of temps) {
        const file = await open(join(this.dir, name), 'wx', 0o600)
        handles.push(file)
        await file.writeFile(header(sampleRate, frames))
      }
      for (let i = 0; i < chunks; i++) {
        const bytes = await readFile(join(this.dir, part(i)))
        if (bytes.length !== this.parts.get(i)) throw Error('原始录音片段大小有变。')
        checksums.push(hash('sha256', bytes))
        const channels = split(bytes)
        await Promise.all(handles.map((file, channel) => file.writeFile(channels[channel])))
      }
      for (const file of handles) {
        await file.sync()
        await file.close()
      }
      for (const [i, name] of tracks.entries()) await rename(join(this.dir, temps[i]), join(this.dir, name))
      // Only publish the commit marker once both tracks have been flushed
      // and renamed. Before this point a restart always uses the source parts.
      await this.atomicWrite(join(this.dir, manifest), JSON.stringify({ sampleRate, frames, checksums }))
      this.checksums = checksums
      await this.clean(Array.from(this.parts.keys(), part))
      this.parts.clear()
    } catch {
      // Preserve mixed playback and every source part. A repeated final PUT
      // or reopening the recording after restart will try to export again.
      await Promise.all(handles.map((file) => file.close().catch(() => {})))
      await this.clean(temps)
    }
  }
}
