// Reads the words in a picture of a page, on the device, with Tesseract (Hebrew and English).
let worker, report = () => {}
async function get(url) { const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status); return new Uint8Array(await r.arrayBuffer()) }
async function start() {
  if (!globalThis.Tesseract) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = new URL('./ocr/tesseract.min.js', import.meta.url); s.onload = ok; s.onerror = () => no(new Error('ocr script')); document.head.append(s) })
  const [heb, eng] = await Promise.all(['heb', 'eng'].map(l => get(new URL(`./ocr/${l}.bin`, import.meta.url))))
  const at = f => new URL('./ocr/' + f, import.meta.url).href
  return Tesseract.createWorker([{ code: 'heb', data: heb }, { code: 'eng', data: eng }], 1, {
    workerPath: at('worker.min.js'), corePath: at('core.wasm.js'), workerBlobURL: false, cacheMethod: 'none', gzip: false,
    logger: m => { if (m.status === 'recognizing text') report(m.progress) }, errorHandler: e => console.warn(e)
  })
}
async function recognize(canvas, mode = '3') {
  worker ||= start().catch(e => { worker = null; throw e })
  const w = await worker; await w.setParameters({ tessedit_pageseg_mode: mode })
  return (await w.recognize(canvas, {}, { blocks: true, text: false })).data
}
export function turn(src, rad) {
  const c = document.createElement('canvas'), x = c.getContext('2d'); c.width = src.width; c.height = src.height
  x.drawImage(src, 0, 0, 1, 1); const e = x.getImageData(0, 0, 1, 1).data // average colour, for the corners
  x.fillStyle = `rgb(${e[0]},${e[1]},${e[2]})`; x.fillRect(0, 0, c.width, c.height); x.translate(c.width / 2, c.height / 2); x.rotate(rad); x.drawImage(src, -c.width / 2, -c.height / 2)
  return c
}
// tilt of the text lines in radians, from their baselines
function tilt(data) {
  const a = []
  for (const l of lines(data)) { const w = l.baseline.x1 - l.baseline.x0; if (w > 60 && l.words.length > 1) a.push([Math.atan2(l.baseline.y1 - l.baseline.y0, w), w]) }
  a.sort((p, q) => p[0] - q[0]); const half = a.reduce((s, p) => s + p[1], 0) / 2; let s = 0
  for (const p of a) if ((s += p[1]) >= half) return p[0]
  return 0
}
const lines = d => (d.blocks || []).flatMap(b => b.paragraphs.flatMap(p => p.lines))
// A clean copy for reading: even light, dark on white, table rules removed, small print enlarged.
function clean(src) {
  const k = src.width < 2000 ? Math.min(3, 2000 / src.width) : Math.min(1, 2600 / src.width), W = Math.round(src.width * k), H = Math.round(src.height * k)
  const c = document.createElement('canvas'); c.width = W; c.height = H
  const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); x.drawImage(src, 0, 0, W, H)
  const im = x.getImageData(0, 0, W, H), p = im.data, n = W * H, g = new Uint8Array(n), hist = new Uint32Array(256)
  for (let i = 0; i < n; i++) hist[g[i] = (p[i * 4] * 3 + p[i * 4 + 1] * 6 + p[i * 4 + 2]) / 10]++
  let med = 0; for (let s = 0; (s += hist[med]) < n / 2;) med++
  if (med < 110) for (let i = 0; i < n; i++) g[i] = 255 - g[i]
  // paper brightness per tile: a high percentile, softened with its neighbours
  const T = 48, tw = Math.ceil(W / T), th = Math.ceil(H / T); let t = new Float32Array(tw * th)
  for (let ty = 0; ty < th; ty++) for (let tx = 0; tx < tw; tx++) {
    const h = new Uint16Array(256); let m = 0
    for (let y = ty * T; y < Math.min(H, ty * T + T); y += 2) for (let q = tx * T; q < Math.min(W, tx * T + T); q += 2) { h[g[y * W + q]]++; m++ }
    let v = 255; for (let s = 0; v > 0 && (s += h[v]) < m * 0.2;) v--
    t[ty * tw + tx] = Math.max(40, v)
  }
  const at = (a, y, q) => a[Math.min(th - 1, Math.max(0, y)) * tw + Math.min(tw - 1, Math.max(0, q))]
  t = t.map((_, i) => { let s = 0; for (let dy = -1; dy < 2; dy++) for (let dx = -1; dx < 2; dx++) s += at(t, (i / tw | 0) + dy, i % tw + dx); return s / 9 })
  for (let y = 0; y < H; y++) { const fy = y / T - 0.5, y0 = Math.floor(fy), b = fy - y0
    for (let q = 0; q < W; q++) { const fx = q / T - 0.5, x0 = Math.floor(fx), a = fx - x0
      const v = (at(t, y0, x0) * (1 - a) + at(t, y0, x0 + 1) * a) * (1 - b) + (at(t, y0 + 1, x0) * (1 - a) + at(t, y0 + 1, x0 + 1) * a) * b
      g[y * W + q] = Math.min(255, g[y * W + q] / v * 250) } }
  // rules are far longer than any letter stroke, or long and very thin (the edges of table cells)
  const thin = (j, run, step, other) => { let ok = 0; for (let r = 4; r <= run - 4; r += 4) { const z = j - r * step; if ((g[z - 6 * other] ?? 255) > 190 && (g[z + 6 * other] ?? 255) > 190) ok++; } return ok > (run - 8) / 4 * 0.85 }
  const wipe = (len, step, count, other) => { const min = 130
    for (let l = 0; l < count; l++) for (let i = 0, run = 0; i <= len; i++) { const j = l * other + i * step
      if (i < len && g[j] < 170) run++; else { if (run > min || run > 48 && thin(j, run, step, other)) for (let r = 1; r <= run; r++) for (const d of [0, -other, other]) { const z = j - r * step + d; if (z >= 0 && z < n) mark[z] = 1 } run = 0 } } }
  const mark = new Uint8Array(n); wipe(W, 1, H, W); wipe(H, W, W, 1)
  for (let i = 0; i < n; i++) { const v = mark[i] ? 255 : g[i]; p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = v; p[i * 4 + 3] = 255 }
  x.putImageData(im, 0, 0); return { c, k }
}
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
// Returns { canvas, lines: [{ y, stroke, words: [{ text, x0, y0, x1, y1 }] }] } in canvas pixels. With straighten, a tilted photo is levelled first.
export async function readPicture(canvas, { straighten = false, progress = () => {} } = {}) {
  let step = 0; report = v => progress(Math.min(1, (step + v) / 2))
  let q = clean(canvas), d = await recognize(q.c)
  if (straighten) {
    const t = tilt(d)
    if (Math.abs(t) > 0.004 && Math.abs(t) < 0.35) { canvas = turn(canvas, -t); q = clean(canvas); d = await recognize(q.c) }
  }
  step = 1
  const found = [], add = (data, extra) => {
    for (const l of lines(data)) {
      const words = l.words.map(w => ({ text: w.text.replace(BIDI, '').trim(), conf: w.confidence, x0: w.bbox.x0 / q.k, x1: w.bbox.x1 / q.k, y0: w.bbox.y0 / q.k, y1: w.bbox.y1 / q.k }))
        .filter(w => w.text && !/^[|_~=—-]+$/.test(w.text) && w.x1 - w.x0 > 1 && w.conf > (extra ? 60 : /[\p{L}\p{N}]/u.test(w.text) ? 35 : 70))
        .filter(w => !found.some(f => f.words.some(o => Math.min(o.x1, w.x1) - Math.max(o.x0, w.x0) > 0.2 * Math.min(o.x1 - o.x0, w.x1 - w.x0) && Math.min(o.y1, w.y1) - Math.max(o.y0, w.y0) > 0.3 * Math.min(o.y1 - o.y0, w.y1 - w.y0))))
      if (!words.length || !/[\p{L}\p{N}]/u.test(words.map(w => w.text).join(''))) continue
      const b = l.baseline, mid = (Math.min(...words.map(w => w.x0)) + Math.max(...words.map(w => w.x1))) / 2 * q.k
      const y = (b.x1 > b.x0 ? b.y0 + (b.y1 - b.y0) * (mid - b.x0) / (b.x1 - b.x0) : l.bbox.y1) / q.k
      found.push({ y, words })
    }
  }
  add(d); add(await recognize(q.c, '11'), true) // second look for lone words, as in tables
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  for (const l of found) l.stroke = stroke(ctx, l.words)
  return { canvas, lines: found }
}
// average thickness of the vertical-run ink relative to letter height: tells bold from regular
function stroke(ctx, words) {
  let runs = 0, ink = 0, hs = []
  for (const w of words) {
    const W = Math.round(w.x1 - w.x0), H = Math.round(w.y1 - w.y0); if (W < 2 || H < 4) continue
    const p = ctx.getImageData(Math.round(w.x0), Math.round(w.y0), W, H).data, g = new Uint8Array(W * H); let lo = 255, hi = 0
    for (let i = 0; i < g.length; i++) { g[i] = (p[i * 4] * 3 + p[i * 4 + 1] * 6 + p[i * 4 + 2]) / 10; lo = Math.min(lo, g[i]); hi = Math.max(hi, g[i]) }
    const t = (lo + hi) / 2; let dark = 0; for (const v of g) if (v < t) dark++
    const inv = dark > g.length / 2; hs.push(H)
    for (let y = 0; y < H; y++) for (let x = 0, on = false; x < W; x++) { const k = (g[y * W + x] < t) !== inv; if (k) { ink++; if (!on) runs++ } on = k }
  }
  hs.sort((a, b) => a - b)
  return runs ? ink / runs / hs[hs.length >> 1] : 0
}
