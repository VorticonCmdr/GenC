// Runs inside a page, a worker or Node, as text. It may only use what
// bench.js puts beside it: mixWords, finish and publicFrame of lab/trace.js.
export async function measure({ builds, image, region, loaded, frames, hashes, warmup, span, rotate }) {
  const decode = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
  const cart = decode(image)
  const oracle = new Uint32Array(decode(hashes).buffer)
  const streams = oracle.length / frames.length
  const start = (module) => {
    const core = new WebAssembly.Instance(module).exports
    new Uint8Array(core.memory.buffer, core.rom_buffer(), core.rom_capacity()).set(cart)
    if (core.load_rom(cart.length, region) !== loaded) throw Error('Another region')
    return core
  }
  // Hashes what the last frame left behind and compares it with the oracle.
  const check = (build, core, count, frame) => {
    const seen = publicFrame({ ...core, run_frame: () => count })
    for (const s of build.streams)
      if (seen[s] !== oracle[frame * streams + s]) throw Error(`${build.name}: stream ${s} is wrong at frame ${frame + 1}`)
  }
  const players = []
  for (const build of builds) {
    const bytes = decode(build.wasm)
    const begin = performance.now()
    const module = await WebAssembly.compile(bytes)
    const player = { build, module, compile: performance.now() - begin, times: [], frames: [] }
    // Warm-up. V8 tiers a module up, not an instance, so this instance is
    // thrown away. With `verify` the first replay checks every frame. Short
    // cases are replayed until `warmup` frames have run.
    let done = 0
    for (let pass = 0; pass === 0 || done < warmup; pass++) {
      const core = start(module)
      let cold = 0
      for (let i = 0; i < frames.length && (build.verify === false ? done < warmup : true); i++, done++) {
        const at = performance.now()
        const count = core.run_frame(frames[i][0], frames[i][1])
        cold += performance.now() - at
        if (!pass && i === Math.min(59, frames.length - 1)) player.cold = cold / (i + 1)
        if (!pass && build.verify !== false) check(build, core, count, i)
      }
    }
    player.warmed = done
    player.core = start(module)
    players.push(player)
  }
  const order = [...players]
  for (let i = 0; i < rotate % order.length; i++) order.push(order.shift())
  for (let from = 0; from < frames.length; from += span) {
    const to = Math.min(from + span, frames.length)
    for (const player of order) {
      const run = player.core.run_frame
      let count
      const begin = performance.now()
      for (let i = from; i < to; i++) count = run(frames[i][0], frames[i][1])
      player.times.push(performance.now() - begin)
      player.frames.push(to - from)
      check(player.build, player.core, count, to - 1)
    }
    order.push(order.shift())
  }
  return players.map(({ build, compile, cold, warmed, times, frames }) => ({ name: build.name, compile, cold, warmed, times, frames }))
}
