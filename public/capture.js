const processing = ['echoCancellation', 'noiseSuppression', 'autoGainControl']
function settings(track) {
  const actual = track.getSettings?.() || {}
  const fields = [...processing, 'voiceIsolation', 'channelCount', 'sampleRate', 'sampleSize', 'latency']
  return Object.fromEntries(fields.filter((k) => k in actual).map((k) => [k, actual[k]]))
}

// This branch stays local. The call's existing mic can keep its echo control.
export class Capture {
  constructor(practice, api) {
    this.p = practice
    this.api = api
    this.pending = new Set()
    this.missing = new Map()
  }
  async prepare() {
    const p = this.p
    this.meta = p.record.capture = { version: 1 }
    try {
      if (!p.ctx.audioWorklet || !window.AudioWorkletNode) return this.fail('worklet-unavailable')
      if (!Number.isInteger(p.ctx.sampleRate) || p.ctx.sampleRate < 8000 || p.ctx.sampleRate > 192000)
        return this.fail('unsupported-sample-rate')
      await Promise.all([p.ctx.audioWorklet.addModule('/pcm.js'), this.openMic()])
      if (this.closed || p.ending) return this.clean()
      const node = (this.node = new AudioWorkletNode(p.ctx, 'encore-pcm', {
        numberOfInputs: 2,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit',
      }))
      node.port.onmessage = (e) => this.receive(e.data)
      node.onprocessorerror = () => this.fail('processor-error')
      Object.assign(this.meta, {
        sampleRate: p.ctx.sampleRate,
        channels: ['mic', 'partner'],
        format: 's16le',
        callSettings: settings(p.mic),
        frames: 0,
        chunks: 0,
        status: 'ready',
      })
      if (this.dry && this.track.readyState !== 'live') {
        this.meta.fallback = 'mic-ended'
        this.releaseDry()
      }
      this.selectMic()
      p.partnerSource.connect(node, 0, 1)
      node.connect(p.ctx.destination)
    } catch (e) {
      this.fail(e.name || 'setup-failed')
    }
  }
  async openMic() {
    const p = this.p
    const id = p.mic.getSettings?.().deviceId
    if (!id) {
      this.meta.fallback = 'no-device-id'
      return
    }
    let expired = false,
      timer
    try {
      const request = navigator.mediaDevices
        .getUserMedia({
          video: false,
          audio: {
            deviceId: { exact: id },
            channelCount: 1,
            sampleRate: p.ctx.sampleRate,
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            voiceIsolation: false,
          },
        })
        .then((stream) => {
          if (expired || this.closed || p.ending) {
            stream.getTracks().forEach((t) => t.stop())
            return
          }
          this.stream = stream
          const track = (this.track = stream.getAudioTracks()[0])
          track.enabled = false
          if (track.getSettings?.().deviceId !== id || track.readyState !== 'live') {
            this.meta.fallback = 'device-mismatch'
            this.releaseDry()
            return
          }
          this.dry = p.ctx.createMediaStreamSource(stream)
        })
      await Promise.race([
        request,
        new Promise((resolve) => {
          timer = setTimeout(() => {
            expired = true
            this.meta.fallback = 'mic-timeout'
            resolve()
          }, 1800)
        }),
      ])
    } catch (e) {
      this.meta.fallback = e.name || 'mic-failed'
      this.releaseDry()
    } finally {
      clearTimeout(timer)
    }
  }
  selectMic() {
    const p = this.p
    const m = this.meta
    m.source = this.dry ? 'raw' : 'call'
    m.settings = this.dry ? settings(this.track) : m.callSettings
    m.processing = [...processing, 'voiceIsolation'].some((k) => m.settings[k])
      ? 'on'
      : processing.every((k) => m.settings[k] === false)
        ? 'off'
        : 'unknown'
    const input = this.dry || p.micNode
    input.connect(this.node, 0, 0)
    if (this.dry) {
      this.track.onmute = () => p.note('capture.mic_muted')
      this.track.onunmute = () => p.note('capture.mic_unmuted')
      this.track.onended = () => {
        if (this.closed || p.ending || !this.dry) return
        m.rawSettings = m.settings
        m.fallback = 'mic-ended'
        this.releaseDry()
        this.selectMic()
        p.note('capture.fallback', { reason: m.fallback })
        p.events.change(p)
      }
    }
  }
  start() {
    if (this.closed || !this.node) return
    this.meta.status = 'recording'
    if (this.track) this.track.enabled = !this.p.muted
    this.node.port.postMessage({ type: 'start', muted: this.p.muted })
    this.p.note('capture.start', { source: this.meta.source, fallback: this.meta.fallback })
  }
  mute(muted) {
    if (this.closed || this.stopping) return
    if (this.track) this.track.enabled = !muted
    this.node?.port.postMessage({ type: 'mute', muted })
  }
  receive({ type, buffer, frame, muted }) {
    if (this.closed) return
    const m = this.meta
    if (type === 'start') m.startFrame = frame
    if (type === 'gate') this.p.note('capture.gate', { muted, gateFrame: frame })
    if (type === 'chunk') {
      m.frames += buffer.byteLength / 4
      const task = this.upload(m.chunks++, new Blob([buffer]))
      this.pending.add(task)
      task.finally(() => this.pending.delete(task))
    }
    if (type === 'end') {
      if (!m.frames) return this.fail('empty')
      m.status = 'complete'
      this.clean()
    }
  }
  async upload(i, data) {
    try {
      await this.api(this.p.path + '/pcm/' + i, 'PUT', data, { signal: AbortSignal.timeout(7000) })
      this.missing.delete(i)
    } catch {
      this.missing.set(i, data)
      if (!this.p.ending) this.p.events.change(this.p)
    }
  }
  stop() {
    if (this.stopping) return this.stopping
    if (this.closed || !this.node) return Promise.resolve()
    this.stopping = new Promise((resolve) => {
      this.resolve = resolve
    })
    if (this.track) this.track.enabled = false
    this.timer = setTimeout(() => this.fail('stop-timeout'), 1800)
    this.node.port.postMessage({ type: 'stop' })
    return this.stopping
  }
  async flush() {
    await this.stopping
    await Promise.all(this.pending)
    await Promise.all([...this.missing].map(([i, data]) => this.upload(i, data)))
    if (this.meta?.sampleRate && !this.meta.error)
      this.meta.status = this.missing.size ? 'incomplete' : 'complete'
    return this.missing.size === 0
  }
  fail(error) {
    if (this.closed) return
    const m = this.meta
    m.status = m.sampleRate ? 'incomplete' : 'unavailable'
    m.error = error
    this.clean()
    this.p.note('capture.error', { error })
    if (this.p.started && !this.p.ending) this.p.events.change(this.p)
  }
  releaseDry() {
    if (this.track) this.track.onended = this.track.onmute = this.track.onunmute = null
    this.stream?.getTracks().forEach((t) => t.stop())
    this.dry?.disconnect()
    this.stream = this.track = this.dry = null
  }
  clean() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    if (this.node) {
      this.node.port.close()
      this.node.disconnect()
    }
    this.releaseDry()
    this.resolve?.()
  }
}
