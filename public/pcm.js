// Both channels use one render clock. Never feed either input back to the speakers.
class PcmRecorder extends AudioWorkletProcessor {
  constructor() {
    super()
    this.active = false
    this.offset = 0
    this.packet = new DataView(new ArrayBuffer(sampleRate * 4))
    this.port.onmessage = ({ data }) => {
      if (data.type === 'start') this.active = true
      if (data.type === 'stop') {
        this.active = false
        this.finished = true
        this.send()
        this.port.postMessage({ type: 'end' })
      }
      if (data.muted !== undefined) this.muted = data.muted
      if (data.type === 'mute')
        this.port.postMessage({ type: 'gate', frame: currentFrame, muted: this.muted })
    }
  }
  send() {
    if (!this.offset) return
    const buffer =
      this.offset === this.packet.byteLength ? this.packet.buffer : this.packet.buffer.slice(0, this.offset)
    this.port.postMessage({ type: 'chunk', buffer }, [buffer])
    this.offset = 0
    this.packet = this.finished ? null : new DataView(new ArrayBuffer(sampleRate * 4))
  }
  process(inputs, outputs) {
    if (!this.active) return !this.finished
    if (!this.started) {
      this.port.postMessage({ type: 'start', frame: currentFrame })
      this.started = true
    }
    const mic = this.muted ? null : inputs[0][0]
    const partner = inputs[1][0]
    // Worklet output is zero-filled by Web Audio. Only read the block length.
    for (let i = 0; i < outputs[0][0].length; i++) {
      this.packet.setInt16(this.offset, mic ? pcm16(mic[i]) : 0, true)
      this.packet.setInt16(this.offset + 2, partner ? pcm16(partner[i]) : 0, true)
      this.offset += 4
      if (this.offset === this.packet.byteLength) this.send()
    }
    return true
  }
}

function pcm16(value) {
  return Math.max(-32768, Math.min(32767, Math.round(value * 32768)))
}

registerProcessor('encore-pcm', PcmRecorder)
