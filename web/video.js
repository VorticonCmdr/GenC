// The core keeps rows a fixed distance apart whatever the display width.
// Painting with a dirty rectangle shows the live width without copying.
const TV = 4 / 3 // what a console's own picture fills, in every mode
const WIDE = 9 / 5 // the same with the margins of widescreen, if it is 320 pixels wide

export function presenter(canvas) {
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw Error('A 2D canvas is required.')
  let image, memory, layout
  return {
    paint(core) {
      const width = core.frame_width()
      const height = core.frame_height()
      const stride = core.frame_stride()
      const margin = core.frame_margin()
      if (memory !== core.memory.buffer || image.height !== height || image.width !== stride) {
        memory = core.memory.buffer
        const bytes = new Uint8ClampedArray(memory, core.framebuffer(), stride * height * 4)
        image = new ImageData(bytes, stride, height)
      }
      // CSS keeps the viewport at 4:3, or 9:5, and uses pixelated scaling.
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
      ctx.putImageData(image, 0, 0, 0, 0, width, height)
      if (layout === (layout = `${width},${margin}`)) return
      canvas.parentElement.classList.toggle('wide', margin > 0)
      // The console's own picture is as large in every mode. In the narrow
      // ones the margins are wider, and the viewport cuts them a little.
      const share = margin ? (TV * width) / (width - margin * 2) / WIDE : 1
      canvas.style.width = `${share * 100}%`
      canvas.style.marginLeft = `${(1 - share) * 50}%`
    },
  }
}
