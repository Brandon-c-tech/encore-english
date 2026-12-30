import { Capture } from './capture.js'
import { audioFrame, journalTime, trainingSnapshot } from './journal.js'

export async function api(path, method = 'GET', data, options = {}) {
  const binary = data instanceof Blob
  const headers = { 'X-Encore': '1' }
  if (data !== undefined) headers['Content-Type'] = binary ? 'application/octet-stream' : 'application/json'
  const r = await fetch('/api/' + path, {
    method,
    headers,
    body: binary ? data : JSON.stringify(data),
    ...options,
  })
  if (!r.ok) throw Error((await r.json().catch(() => ({}))).error || '连接本地服务失败。')
  return r.headers.get('content-type')?.includes('application/sdp') ? r.text() : r.json()
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const voiceUrl = (name) => '/voice/' + name + '.mp3'
export const audioConstraints = (deviceId) => ({
  video: false,
  audio: {
    deviceId: deviceId ? { exact: deviceId } : undefined,
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
})
export const audioError = (e) =>
  ({
    NotAllowedError: '请在地址栏的网站设置中允许使用麦克风，并检查系统的麦克风权限。',
    NotFoundError: '没有检测到麦克风，请连接设备后重试。',
    OverconstrainedError: '选中的设备不可用，请在设置中切换到系统默认麦克风。',
    NotReadableError: '无法读取麦克风，请检查设备是否被占用。',
    AbortError: '连接已取消。',
  })[e.name] || (e.message === 'Failed to fetch' ? '无法连接本机服务，请确认已启动 Encore。' : e.message)

export class Practice {
  constructor(scene, lesson, prefs, events) {
    this.scene = scene
    this.lesson = lesson
    this.prefs = { ...prefs }
    this.events = events
    this.guided = prefs.mode === 'guided'
    this.extend = prefs.focus === 'extend'
    this.phrase = prefs.phrase
    this.variant = ['casual', 'clear', 'warm']
    this.parts = []
    this.pending = []
    this.missing = new Set()
    this.sendMeta = Promise.resolve()
    this.abort = new AbortController()
    this.turns = []
    this.index = 0
    this.muted = false
    this.id = crypto.randomUUID()
    this.path = 'recordings/' + this.id
    this.status = '准备麦克风'
  }
  elapsed() {
    return this.startTime ? Math.max(0, Math.round((this.stopTime || performance.now()) - this.startTime)) : 0
  }
  note(type, details = {}) {
    this.record?.log?.push({ at: journalTime(this), ctxFrame: audioFrame(this), type, ...details })
  }
  set(text) {
    this.status = text
    this.events.change(this)
  }
  async start() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.AudioContext)
      throw Error('请用新版 Chrome 打开本机地址，允许使用麦克风。')
    this.ctx = new AudioContext()
    const audioReady = this.ctx.resume()
    this.stream = await navigator.mediaDevices.getUserMedia(audioConstraints(this.prefs.device))
    if (this.ending) {
      this.clean()
      return
    }
    await audioReady
    if (this.ending) {
      this.clean()
      return
    }
    this.mic = this.stream.getAudioTracks()[0]
    this.mic.onended = () => this.interrupt('麦克风已断开。')
    this.mix = this.ctx.createMediaStreamDestination()
    this.analyser = this.ctx.createAnalyser()
    this.analyser.fftSize = 512
    this.levels = new Uint8Array(512)
    this.micNode = this.ctx.createMediaStreamSource(this.stream)
    this.micNode.connect(this.analyser).connect(this.mix)
    // Tap remote speech and local examples before playback volume, ducking and mixdown.
    this.partnerSource = this.ctx.createGain()
    this.speaker = this.ctx.createGain()
    this.partnerSource.connect(this.speaker)
    this.speaker.gain.value = 0.9
    this.speaker.connect(this.mix)
    if (this.freestyle) {
      await this.monitor()
      if (this.ending) return
    } else this.speaker.connect(this.ctx.destination)
    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find((t) =>
      MediaRecorder.isTypeSupported(t),
    )
    if (!mimeType) throw Error('该浏览器无法录制音频，请使用新版 Chrome。')
    this.recorder = new MediaRecorder(this.mix.stream, { mimeType, audioBitsPerSecond: 96000 })
    this.record = {
      id: this.id,
      sceneId: this.scene.id,
      sceneTitle: this.scene.title,
      focus: this.prefs.focus,
      mode: this.prefs.mode,
      phraseIndex: this.prefs.phraseIndex,
      mimeType,
      startedAt: new Date().toISOString(),
      durationMs: 0,
      status: 'recording',
      turns: this.turns,
      log: [],
    }
    if (this.freestyle) this.configureRecord()
    this.record.training = trainingSnapshot(this, this.studio)
    this.capture = new Capture(this, api)
    const preparing = this.capture.prepare()
    let first
    if (this.guided) {
      this.set('准备本地语音')
      first = await this.clip(0)
    } else {
      this.set('连接实时语音')
      await this.connect()
    }
    await preparing
    if (this.ending) return
    this.record.startedAt = new Date().toISOString()
    await api(this.path, 'PUT', this.record)
    this.registered = true
    if (this.ending) {
      this.discardEmpty()
      return
    }
    if (this.preflightFailure) throw this.preflightFailure
    if (this.mic.readyState !== 'live') throw Error('麦克风已断开，请重新连接。')
    this.recorder.ondataavailable = (e) => this.savePart(e.data)
    this.recorder.onerror = () => this.interrupt('录音设备返回错误。')
    this.recorder.start(1000)
    this.startTime = performance.now()
    this.started = true
    this.record.startedAt = new Date().toISOString()
    this.note('recording.start', {
      focus: this.current ?? this.prefs.focus,
      baseLatency: this.ctx.baseLatency,
      outputLatency: this.ctx.outputLatency,
    })
    this.ctx.onstatechange = () => {
      if (!this.ending) this.note('audio.context', { state: this.ctx.state })
    }
    this.mic.onmute = () => this.note('audio.mic_muted')
    this.mic.onunmute = () => this.note('audio.mic_unmuted')
    this.capture.start()
    if (this.freestyle) {
      this.onRecording()
      return
    }
    this.set(this.phrase ? '准备示范' : '等待 ' + this.studio.profile.partner + ' 开口')
    if (this.guided) this.play(first)
    else {
      this.dc.send(JSON.stringify({ type: 'response.create' }))
      this.openingTimer = setTimeout(() => {
        if (!this.received) this.interrupt('对方没有返回语音，请检查连接后重试。')
      }, 20000)
    }
  }
  async connect() {
    this.mic.enabled = false
    const pc = (this.pc = new RTCPeerConnection())
    pc.addTrack(this.mic, this.stream)
    pc.ontrack = ({ streams, track }) => {
      if (this.ending) return
      const stream = streams[0] || new MediaStream([track])
      // Chromium needs a playing media element to pull the remote WebRTC track.
      this.sink = new Audio()
      this.sink.muted = true
      this.sink.srcObject = stream
      this.sink.play().catch(() => {})
      this.remote = this.ctx.createMediaStreamSource(stream)
      this.remote.connect(this.partnerSource)
    }
    const dc = (this.dc = pc.createDataChannel('oai-events'))
    dc.onmessage = ({ data }) => {
      try {
        this.message(JSON.parse(data))
      } catch (e) {
        console.warn('语音事件处理失败', e.name)
      }
    }
    const ready = new Promise((resolve, reject) => {
      this.reject = reject
      this.timeout = setTimeout(
        () => reject(Error('实时连接超时。可关闭 VPN 后重试，或切换到本地跟练。')),
        25000,
      )
      dc.onopen = () => {
        if (this.freestyle) return

        clearTimeout(this.timeout)
        resolve()
      }
      if (this.freestyle)
        this.connected = () => {
          clearTimeout(this.timeout)
          resolve()
        }
      dc.onclose = () => this.interrupt('实时连接已断开。')
      pc.onconnectionstatechange = () => {
        clearTimeout(this.reconnect)
        if (pc.connectionState === 'failed') this.interrupt('实时语音网络中断。')
        if (pc.connectionState === 'disconnected')
          this.reconnect = setTimeout(() => this.interrupt('实时连接已中断。'), 6000)
      }
    })
    const offer = async () => {
      const desc = await pc.createOffer()
      await pc.setLocalDescription(desc)
      const sdp = this.freestyle
        ? await this.answer(pc)
        : await api(
            'session',
            'POST',
            {
              sdp: desc.sdp,
              sceneId: this.scene.id,
              focus: this.prefs.focus,
              speed: this.prefs.speed,
              pause: this.prefs.pause,
            },
            { signal: this.abort.signal },
          )
      if (!this.ending) await pc.setRemoteDescription({ type: 'answer', sdp })
    }
    await Promise.all([ready, offer()])
  }
  message(e) {
    if (this.closed) return
    const type = e.type
    if (this.ending && !type.startsWith('conversation.item.input_audio_transcription.')) return
    const id = e.item_id
    const turn = (role) => {
      const prev = this.turns.find((t) => t.id === id)
      if (prev) return prev
      const t = { role, id, text: '', at: this.elapsed() }
      this.turns.push(t)
      return t
    }
    if (type === 'input_audio_buffer.speech_started') {
      turn('user')
      this.note('speech.start', { turnId: id, serverMs: e.audio_start_ms })
      this.set('正在听你说')
    } else if (type === 'input_audio_buffer.speech_stopped') {
      const t = turn('user')
      t.endMs = this.elapsed()
      this.note('speech.stop', { turnId: id, serverMs: e.audio_end_ms })
      this.set(this.studio.profile.partner + ' 正在思考')
    } else if (type === 'conversation.item.input_audio_transcription.completed') {
      turn('user').text = (e.transcript || '').trim()
      this.events.change(this)
    } else if (type === 'conversation.item.input_audio_transcription.failed') {
      this.note('transcript.error', { turnId: id })
      this.transcriptError = true
      this.events.change(this)
    } else if (type === 'response.output_audio_transcript.delta') {
      turn('assistant').text += e.delta
      this.events.change(this)
    } else if (type === 'response.output_audio_transcript.done') {
      turn('assistant').text = e.transcript
      this.events.change(this)
    } else if (type === 'output_audio_buffer.started') {
      this.note('partner.start', { responseId: e.response_id })
      this.received = true
      if (!this.ending) this.mic.enabled = !this.muted
      this.set(this.studio.profile.partner + ' 正在说话')
    } else if (['output_audio_buffer.stopped', 'output_audio_buffer.cleared'].includes(type)) {
      this.note('partner.stop', { responseId: e.response_id, cleared: type.endsWith('.cleared') })
      if (this.status !== '正在听你说') this.set('轮到你了')
    } else if (type === 'response.done' && e.response?.status === 'failed')
      this.interrupt('实时模型未能继续对话，请检查服务额度。')
    else if (
      type === 'error' &&
      !['response_cancel_not_active', 'conversation_already_has_active_response'].includes(e.error?.code)
    )
      this.interrupt('实时语音返回错误，请重试。')
  }
  async clip(index) {
    const name =
      this.scene.id +
      '-' +
      (this.phrase
        ? 'phrase-' + this.prefs.phraseIndex + '-' + this.variant[index]
        : this.extend
          ? 'dialog-' + index * 2
          : index)
    const r = await fetch(voiceUrl(name), { signal: this.abort.signal })
    if (!r.ok) throw Error('本地语音缺失，请检查 voice 目录。')
    return this.ctx.decodeAudioData(await r.arrayBuffer())
  }
  play(buffer) {
    if (this.ending) return
    const node = (this.player = this.ctx.createBufferSource())
    node.buffer = buffer
    node.playbackRate.value = this.prefs.speed
    node.connect(this.partnerSource)
    this.note('example.start', {
      index: this.index,
      variant: this.phrase ? this.variant[this.index] : undefined,
      turn: this.turns.length,
    })
    this.turns.push({
      role: 'assistant',
      at: this.elapsed(),
      text: this.phrase
        ? this.phrase[this.variant[this.index]]
        : this.extend
          ? this.lesson.dialog[this.index * 2]
          : this.scene.turns[this.index].question,
    })
    this.playing = true
    node.onended = () => {
      if (this.ending || this.player !== node) return
      this.playing = false
      this.note('example.end', { index: this.index })
      this.turns.push({ role: 'user', at: this.elapsed(), text: '', prompt: this.index })
      this.set('轮到你了')
    }
    node.start()
    this.set(
      this.phrase
        ? '听示范 · ' + ['随和', '清晰', '亲切'][this.index]
        : this.studio.profile.partner + ' 正在说话',
    )
  }
  async next(repeat = false) {
    if (this.playing || this.ending) return
    const i = repeat ? this.index : this.index + 1
    if (i > 2) return
    this.playing = true
    this.note(repeat ? 'example.repeat' : 'example.next', { index: i })
    this.set('准备下一句')
    try {
      const buf = await this.clip(i)
      this.index = i
      this.play(buf)
    } catch (e) {
      if (!this.ending) {
        this.playing = false
        this.set('加载出错，请重试')
      }
    }
  }
  volume() {
    if (!this.analyser || !this.started || this.ending) return 0
    this.analyser.getByteTimeDomainData(this.levels)
    return Math.min(
      1,
      Math.sqrt(this.levels.reduce((n, x) => n + (x - 128) ** 2, 0) / this.levels.length) / 18,
    )
  }
  toggle() {
    if (!this.started || this.ending) return
    this.muted = !this.muted
    this.mic.enabled = !this.muted
    this.capture?.mute(this.muted)
    this.note(this.muted ? 'mute' : 'unmute')
    this.events.change(this)
  }
  interrupt(why) {
    if (this.ending) return
    if (!this.started) {
      this.preflightFailure = Error(why)
      this.reject?.(this.preflightFailure)
      return
    }
    this.events.interrupt(why)
  }
  saveMeta() {
    this.record.durationMs = this.elapsed()
    const copy = structuredClone(this.record)
    this.sendMeta = this.sendMeta.catch(() => {}).then(() => api(this.path, 'PUT', copy))
    this.sendMeta.catch(() => {})
    return this.sendMeta
  }
  async upload(i) {
    try {
      await api(this.path + '/chunks/' + i, 'PUT', this.parts[i], {
        keepalive: this.parts[i].size < 50000,
        signal: AbortSignal.timeout(7000),
      })
      this.missing.delete(i)
    } catch {
      this.missing.add(i)
      this.events.change(this)
    }
  }
  savePart(blob) {
    if (!blob.size) return
    const i = this.parts.push(blob) - 1
    this.pending.push(this.upload(i))
    if (i % 4 === 0 && !this.ending) this.saveMeta()
  }
  clean() {
    this.closed = true
    this.capture?.clean()
    if (this.freestyle) this.shutdown()
    this.abort.abort()
    clearTimeout(this.timeout)
    clearTimeout(this.reconnect)
    clearTimeout(this.openingTimer)
    if (this.player) {
      this.player.stop()
      this.player = null
    }
    this.stream?.getTracks().forEach((t) => t.stop())
    this.mix?.stream.getTracks().forEach((t) => t.stop())
    this.pc?.close()
    if (this.sink) this.sink.srcObject = null
    if (this.ctx?.state !== 'closed') this.ctx?.close().catch(() => {})
  }
  discardEmpty() {
    if (this.registered) api(this.path, 'DELETE').catch(() => {})
  }
  async finish(interrupted = false) {
    this.ending = true
    this.stopTime = performance.now()
    if (this.mic) this.mic.enabled = false
    if (!this.started) {
      this.clean()
      this.discardEmpty()
      return
    }
    this.note('recording.stop', {
      interrupted: !!interrupted,
      reason: typeof interrupted === 'string' ? interrupted : undefined,
    })
    const captured = this.capture?.stop()
    this.set('正在保存录音')
    const stopped = new Promise((resolve) => {
      if (this.recorder.state === 'inactive') {
        resolve()
        return
      }
      this.recorder.onstop = resolve
      this.recorder.stop()
    })
    // Checkpoint both the final packet counts and the log before waiting for
    // late transcripts or the mentor. A failed save stays eligible for retry.
    await Promise.all([stopped, captured])
    if (!this.guided) this.saveMeta()
    if (this.guided) this.stream.getTracks().forEach((t) => t.stop())
    if (this.player) {
      this.player.stop()
      this.player = null
    }
    this.speaker.gain.value = 0
    if (this.freestyle) await this.closeLive()
    else if (!this.guided && !interrupted) {
      // Let the last already-sent utterance finish transcribing without capturing additional audio.
      // A disabled track sends silence, letting VAD commit the user's final words.
      const end = performance.now() + 4200
      while (performance.now() < end && this.turns.some((t) => t.role === 'user' && !t.text)) await delay(120)
    }
    this.clean()
    await Promise.all(this.pending)
    if (this.freestyle) await this.finishAnalysis()
    if (!this.parts.length && !this.record.capture?.frames) {
      this.discardEmpty()
      throw Error('未收到录音数据，请重新练习并检查麦克风。')
    }
    this.record.durationMs = this.elapsed()
    this.record.expectedChunks = this.parts.length
    this.record.status = interrupted ? 'interrupted' : 'complete'
    return this.flush()
  }
  async flush() {
    const [pcmSaved] = await Promise.all([
      this.capture?.flush(),
      ...[...this.missing].map((i) => this.upload(i)),
    ])
    const result = await this.saveMeta()
    if (this.missing.size) throw Error('仍有录音片段未写入磁盘。')
    if (this.parts.length && (!result.contiguousBytes || result.contiguousChunks !== this.parts.length))
      throw Error('录音分片不完整。')
    const c = this.record.capture
    if (
      pcmSaved === false ||
      (c?.frames &&
        (!result.pcm?.finalized || result.pcm.frames !== c.frames || result.pcm.chunks !== c.chunks))
    )
      throw Error('独立音轨还没有保存完整，请重试。下载备份只包含双人混音。')
    return result
  }
  download() {
    const url = URL.createObjectURL(new Blob(this.parts, { type: this.record.mimeType }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'Encore-' + this.id + (this.record.mimeType.includes('mp4') ? '.m4a' : '.webm')
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
}
