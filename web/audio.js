// Plays interleaved 16-bit stereo chunks in arrival order and reports how
// many frames have been consumed. The page paces the console from that count.
class ConsoleOutput extends AudioWorkletProcessor {
  constructor() {
    super()
    this.queue = []
    this.offset = this.consumed = this.underruns = this.generation = 0
    this.started = false
    this.port.onmessage = ({ data }) => {
      if (data.reset) {
        this.generation = data.reset
        this.queue.length = 0
        this.offset = this.consumed = this.underruns = 0
        this.started = false
      } else if (data.samples && data.generation === this.generation) {
        this.queue.push(data.samples)
        if (this.queue.length >= 3) this.started = true
      }
    }
  }
  process(_, outputs) {
    const [left, right] = outputs[0]
    if (!this.started) return true
    let i = 0
    while (i < left.length && this.queue.length) {
      const samples = this.queue[0]
      while (i < left.length && this.offset < samples.length) {
        left[i] = samples[this.offset++] / 32768
        right[i] = samples[this.offset++] / 32768
        i++
      }
      if (this.offset === samples.length) {
        this.queue.shift()
        this.offset = 0
      }
    }
    if (i < left.length) this.underruns++
    this.consumed += i
    this.port.postMessage({
      generation: this.generation,
      consumed: this.consumed,
      underruns: this.underruns,
    })
    return true
  }
}
registerProcessor('console-output', ConsoleOutput)
