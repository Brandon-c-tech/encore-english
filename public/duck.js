// Only affect the headphones. The archive and WebRTC uplink keep both sources at full level.
class SpeakerDucking extends AudioWorkletProcessor {
  constructor() {
    super()
    this.speech = 0
    this.quiet = 0
    this.gain = 1
    this.ducking = false
    this.attack = 1 - Math.exp(-1 / (sampleRate * 0.024))
    this.release = 1 - Math.exp(-1 / (sampleRate * 0.046))
  }
  process(inputs, outputs) {
    const mic = inputs[1]?.[0],
      remote = inputs[0]?.[0],
      out = outputs[0][0]
    const dt = out.length / sampleRate
    let power = 0
    if (mic) for (let i = 0; i < mic.length; i++) power += mic[i] * mic[i]
    if (power / out.length > 0.015 ** 2) {
      this.quiet = 0
      this.speech = Math.min(0.15, this.speech + dt)
      if (this.speech >= 0.09) this.ducking = true
    } else {
      this.quiet += dt
      if (this.quiet > 0.045) this.speech = 0
      if (this.quiet > 0.36) this.ducking = false
    }
    const target = this.ducking ? 0.11 : 1
    const rate = this.ducking ? this.attack : this.release
    for (let i = 0; i < out.length; i++) {
      this.gain += (target - this.gain) * rate
      out[i] = (remote ? remote[i] : 0) * this.gain
    }
    return true
  }
}
registerProcessor('speaker-ducking', SpeakerDucking)
