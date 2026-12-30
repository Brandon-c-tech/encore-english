import { Practice, api } from './audio.js'
import { audioFrame, journalTime } from './journal.js'
import { goals } from './goals.js'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const tiny = /^(uh[ -]?huh|m+[ -]?hm+|m+|hmm+|ah|oh|yeah|yep|right|okay|ok|uh|um|wow)[,.!… ]*$/i
const isText = (t) => t.text.trim() && /[\p{L}\p{N}]/u.test(t.text)
const recent = (t) => ({ id: t.id, role: t.role, text: t.text.trim().slice(-880), at: t.at, cue: t.cue })
const searching =
  /(?:\b(?:to|because|the|and|or|with|well|um+|uh+|my|your|our|but|like|a|an|that|trying)|[,，…])\s*$/i

// A substantive reply is stronger evidence than silence alone. Leave room for
// late final words when the speakers overlap, and ignore brief backchannels.
function assessmentDelay(user, partner, slow) {
  if (searching.test(user.text)) return 3100
  if (slow) return 1700
  if (partner && partner.at >= user.at && partner.endMs - user.endMs >= 400) {
    const words = partner.text
      .replace(/\[[^\]]*\]?/g, '')
      .trim()
      .split(/\s+/)
    if (words.length >= 2 && words.some((word) => !tiny.test(word))) return 520
  }
  return 1700
}

// GPT-Live sends timestamped text fragments, not one completed event per speaker turn.
// Keep one open utterance per person. A brief interjection needn't split the other person's thought.
export class Timeline {
  constructor(turns) {
    this.turns = turns
    this.open = {}
    this.seen = new Set()
    this.n = 0
  }
  append(e) {
    if (typeof e.delta !== 'string' || !e.delta || this.seen.has(e.event_id)) return
    if (e.event_id) this.seen.add(e.event_id)
    const role = e.type === 'session.input_transcript.delta' ? 'user' : 'assistant'
    let t = this.open[role]
    const other = this.open[role === 'user' ? 'assistant' : 'user']
    const at = Math.max(0, Math.round(e.start_ms || 0))
    const gap = at - (t?.endMs || 0)
    const unfinished = role === 'user' && t && searching.test(t.text)
    const responded =
      other &&
      t &&
      other.at >= t.at &&
      other.endMs > t.endMs &&
      other.endMs - other.at >= 900 &&
      !tiny.test(other.text.trim())
    if (
      !t ||
      t.sealed ||
      gap > (unfinished ? 3100 : 2200) ||
      (responded && !unfinished && gap >= 400) ||
      (gap >= 1000 && /[.!?。！？]$/.test(t.text.trim()))
    ) {
      t = { id: 'u' + ++this.n, role, text: '', at, endMs: at }
      this.open[role] = t
      const later = this.turns.findIndex((x) => x.at > at)
      if (later === -1) this.turns.push(t)
      else this.turns.splice(later, 0, t)
    }
    // The recognizer can emit a punctuation mark glued to the next word.
    t.text = (t.text + e.delta)
      .replace(/ +([.,;!?])/g, '$1')
      .replace(/([.!?])(?=[A-Z](?:[a-z]|\b))/g, '$1 ')
      .replace(/([,;!?])(?=[A-Za-z])/g, '$1 ')
      .replace(/ +/g, ' ')
      .trimStart()
    t.endMs = Math.max(t.endMs, e.end_ms || at)
    return t
  }
}

export class Freestyle extends Practice {
  constructor(setup, events) {
    super(
      { id: 'freestyle', title: setup.title },
      null,
      { ...setup, mode: 'live', focus: 'freestyle' },
      events,
    )
    this.freestyle = true
    this.plan = setup.plan.slice()
    this.timeline = new Timeline(this.turns)
    this.analyzed = new Set()
    this.pendingEvents = new Map()
    this.mentorState = '教练在听'
    this.current = this.plan[0]
    this.lastInput = 0
    this.lastSteer = -Infinity
  }
  async monitor() {
    const ctx = this.ctx
    try {
      await ctx.audioWorklet.addModule('/duck.js')
      if (this.ending) return
      const monitor = new AudioWorkletNode(ctx, 'speaker-ducking', {
        numberOfInputs: 2,
        outputChannelCount: [1],
      })
      monitor.onprocessorerror = () => {
        if (this.ending) return
        monitor.disconnect()
        this.speaker.connect(ctx.destination)
      }
      this.speaker.connect(monitor, 0, 0)
      this.micNode.connect(monitor, 0, 1)
      monitor.connect(ctx.destination)
      this.monitorNode = monitor
    } catch {
      if (!this.ending) this.speaker.connect(ctx.destination)
    }
  }
  configureRecord() {
    Object.assign(this.record, {
      plan: this.plan,
      topic: this.prefs.topic,
      custom: this.prefs.custom,
      engine: 'gpt-live-1.2',
      ducking: !!this.monitorNode,
      fragments: [],
      observations: [],
      coaching: [],
      assessments: 0,
    })
    this.audible = this.ctx.createAnalyser()
    this.audible.fftSize = 1024
    this.samples = new Float32Array(1024)
    this.speaker.connect(this.audible)
  }
  async answer(pc) {
    if (pc.iceGatheringState !== 'complete') {
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer)
          pc.removeEventListener('icegatheringstatechange', check)
          resolve()
        }
        const check = () => {
          if (pc.iceGatheringState === 'complete') done()
        }
        const timer = setTimeout(done, 1500)
        pc.addEventListener('icegatheringstatechange', check)
      })
    }
    if (this.ending) throw Error('已取消通话。')
    const { topic, custom, speed, pause } = this.prefs
    return api(
      'freestyle',
      'POST',
      { sdp: pc.localDescription.sdp, plan: this.plan, topic, custom, speed, pause },
      { signal: this.abort.signal },
    )
  }
  onRecording() {
    this.mic.enabled = !this.muted
    this.set('已接通')
    this.welcome = setTimeout(() => {
      if (!this.turns.length && !this.ending) this.set('已接通，随时可以开口')
    }, 5800)
  }
  remoteVolume() {
    if (!this.audible) return 0
    this.audible.getFloatTimeDomainData(this.samples)
    let power = 0
    for (const x of this.samples) power += x * x
    return Math.min(1, Math.sqrt(power / this.samples.length) * 7)
  }
  message(e) {
    if (this.closed) return
    switch (e.type) {
      case 'session.started':
        this.note('live.start')
        this.connected()
        return
      case 'session.input_transcript.delta':
      case 'session.output_transcript.delta': {
        if (this.ending && e.start_ms > this.elapsed() + 250) return
        const t = this.timeline.append(e)
        if (!t) return
        this.record?.fragments?.push([
          journalTime(this),
          audioFrame(this),
          e.start_ms,
          e.end_ms,
          t.id,
          t.role,
          e.delta,
        ])
        if (t.role === 'user') this.lastInput = performance.now()
        this.queueAssessment()
        this.events.change(this)
        return
      }
      case 'session.thinking.appended':
      case 'session.instructions.appended': {
        const sent = this.pendingEvents.get(e.client_event_id)
        if (sent) {
          sent.acceptedAt = this.elapsed()
          this.note('steer.accepted', { index: this.record.coaching.indexOf(sent) })
          this.pendingEvents.delete(e.client_event_id)
          this.events.change(this)
        }
        return
      }
      case 'session.closed':
        this.note('live.close', { reason: e.reason })
        this.record.usageSeconds = e.usage?.seconds
        this.record.closedReason = e.reason
        this.closedLive = true
        this.resolveClose?.()
        if (!this.ending) this.interrupt('通话已结束。')
        return
      case 'error': {
        const id = e.error?.event_id || e.client_event_id
        const sent = this.pendingEvents.get(id)
        this.note('live.error', {
          code: e.error?.code,
          index: sent ? this.record.coaching.indexOf(sent) : undefined,
        })
        if (sent || e.error?.code === 'context_injection_incomplete') {
          if (sent) sent.failed = true
          this.pendingEvents.delete(id)
          if (!this.ending) {
            this.mentorState = '引导暂未送达'
            this.events.change(this)
          }
        } else if (!this.started) this.interrupt('无法启动 GPT-Live 会话。')
        else if (!this.ending) {
          this.record.liveWarning = e.error?.code || 'unknown'
          this.set('语音服务出现波动')
        }
      }
    }
  }
  queueAssessment() {
    const { user, assistant } = this.timeline.open
    if (!user || user.sealed || this.inflight || this.ending) return
    const wait = assessmentDelay(user, assistant, this.prefs.pause === 'slow')
    const deadline = this.lastInput + wait
    if (deadline === this.assessAt) return
    this.assessAt = deadline
    this.schedule(Math.max(0, deadline - performance.now()))
  }
  schedule(ms) {
    clearTimeout(this.debounce)
    if (this.ending) return
    this.debounce = setTimeout(() => {
      if (this.ending) return
      if (this.volume() > 0.1 && performance.now() - this.lastInput < 3600) this.schedule(300)
      else {
        this.assessAt = null
        this.process()
      }
    }, ms)
  }
  update(type, content, focus, source) {
    if (this.ending || this.dc?.readyState !== 'open') return false
    const event_id = 'coach_' + crypto.randomUUID()
    const sent = { at: this.elapsed(), focus, source, type, content }
    try {
      this.dc.send(JSON.stringify({ type, event_id, delegation_id: null, content }))
      this.record.coaching.push(sent)
      this.note('steer.sent', { index: this.record.coaching.length - 1, focus, source })
      this.pendingEvents.set(event_id, sent)
      return true
    } catch {
      return false
    }
  }
  revisit() {
    this.note('revisit', { focus: this.current })
    const g = goals.find((g) => g.id === this.current)
    return this.update(
      'session.instructions.append',
      'The caller asked to practice again. For the next exchange only, ' +
        g.guide +
        ' Use a different example; never announce a lesson.',
      g.id,
      'manual',
    )
  }
  process() {
    if (this.inflight) return this.inflight
    const candidates = this.turns.filter((t) => t.role === 'user' && isText(t) && !this.analyzed.has(t.id))
    if (!candidates.length) return
    const turns = this.turns.filter(isText).slice(-14)
    const targets = candidates.filter((t) => turns.includes(t)).map((t) => t.id)
    if (!targets.length) return
    for (const t of candidates) {
      t.sealed = true
      this.analyzed.add(t.id)
    }
    const observations = this.record.observations
    const input = {
      plan: this.plan,
      coachTier: this.prefs.coachTier === 'default' ? 'default' : 'fast',
      turns: turns.map(recent),
      targets,
      observations: observations.slice(-48),
    }
    const started = performance.now()
    const request = (this.requestIndex = (this.requestIndex ?? 0) + 1)
    this.note('mentor.request', {
      request,
      targets,
      focus: this.current,
      context: turns.map((t) => t.id),
      tier: input.coachTier,
    })
    this.mentorState = '教练在整理'
    this.events.change(this)
    // One stateful sequence per call: each assessment uses the preceding observations.
    // All speech, playback, recording and hints run independently of this promise.
    this.inflight = api('mentor', 'POST', input, { signal: AbortSignal.timeout(15000) })
      .then((result) => {
        if (this.persisted) return
        const batch = result.observations.filter(
          (o) => targets.includes(o.turnId) && this.plan.includes(o.id),
        )
        observations.push(...batch)
        this.record.assessments++
        if (result.engine) this.record.mentor = result.engine
        this.mentorState = '教练在听'
        const decision = (action) =>
          this.note('mentor.result', {
            request,
            action,
            elapsedMs: Math.round(performance.now() - started),
            engine: result.engine,
            focus: result.focus,
            direction: result.direction,
            observationStart: observations.length - batch.length,
            observationCount: batch.length,
          })
        if (this.ending) return decision('closing')
        if (this.volume() > 0.1 || performance.now() - this.lastInput < 400) return decision('speaking')
        if (this.turns.some((t) => t.role === 'user' && !this.analyzed.has(t.id) && isText(t)))
          return decision('new-input')
        this.current = result.focus
        const last = this.record.coaching.findLast((x) => x.type === 'session.instructions.append')
        const direction =
          'Private guidance for the next natural opening only. ' +
          result.direction +
          ' Keep listening; never announce this direction or interrupt to act on it.'
        if (
          !last ||
          this.elapsed() - this.lastSteer > 33000 ||
          ((last.focus !== result.focus || last.content !== direction) &&
            this.elapsed() - this.lastSteer > 8800)
        ) {
          const missed = batch.find((x) => x.state === 'missed' || x.state === 'prompted')
          if (missed)
            this.update(
              'session.thinking.append',
              'The caller may benefit from another chance to ' +
                {
                  followup: 'ask about a specific detail',
                  priority: 'set priorities',
                  story: 'share a concrete anecdote',
                  tradeoff: 'explain repeat use',
                  stance: 'express an opinion',
                  trust: 'delegate a decision',
                }[missed.id] +
                ' in a different situation later.',
              missed.id,
              'observation',
            )
          const ok = this.update('session.instructions.append', direction, result.focus, 'mentor')
          if (ok) this.lastSteer = this.elapsed()
          decision(ok ? 'sent' : 'undelivered')
        } else decision('cooldown')
      })
      .catch((e) => {
        if (this.persisted) return
        this.note('mentor.error', {
          request,
          elapsedMs: Math.round(performance.now() - started),
          error: e.name,
        })
        this.mentorState = '教练暂不可用，通话继续'
        this.record.coachErrors = (this.record.coachErrors || 0) + 1
      })
      .finally(() => {
        this.inflight = null
        if (!this.ending) {
          this.events.change(this)
          this.queueAssessment()
        }
      })
    return this.inflight
  }
  async closeLive() {
    clearTimeout(this.debounce)
    if (!this.closedLive && this.dc?.readyState === 'open') {
      const close = new Promise((done) => (this.resolveClose = done))
      try {
        this.dc.send(JSON.stringify({ type: 'session.close' }))
        await Promise.race([close, sleep(1900)])
      } catch {}
    }
  }
  shutdown() {
    clearTimeout(this.debounce)
    clearTimeout(this.welcome)
    this.pendingEvents.clear()
    this.monitorNode?.disconnect()
  }
  async finishAnalysis() {
    const settle = async () => {
      if (this.inflight) await this.inflight
      if (!this.persisted) await this.process()
    }
    await Promise.race([settle(), sleep(4400)])
    const duration = this.elapsed()
    for (let i = this.turns.length - 1; i >= 0; i--) {
      const t = this.turns[i]
      t.text = t.text.trim()
      // A remote caption may arrive before that audio has reached local playback.
      if (!isText(t) || (t.role === 'assistant' && t.at >= duration)) this.turns.splice(i, 1)
    }
    this.persisted = true
    if (this.inflight) {
      this.note('mentor.unfinished', { request: this.requestIndex })
      this.record.coachErrors = (this.record.coachErrors || 0) + 1
    }
  }
}
