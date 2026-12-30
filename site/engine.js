// Hebrew-aware PDF text editing on top of MuPDF.
// Reads glyph positions off the page, rebuilds typing order from them, and writes edits back as positioned glyphs.
export const FONTS = { arimo: 'Arial style', david: 'David', tinos: 'Times style', frank: 'Frank Ruhl', heebo: 'Heebo' }
const LRM = '\u200e'
const isMark = c => /[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]/.test(c)
const isR = c => /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(c) && !isMark(c)
const isL = c => /\p{L}/u.test(c) && !isR(c)
const isN = c => /[0-9]/.test(c)
const isET = c => /[#$%\u00a2-\u00a5\u00b0\u20a0-\u20cf]/.test(c)
const isCtl = c => /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(c)
const MIR = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' }

export function guessDir(text, fallback = 'rtl') {
  let r = 0, l = 0
  for (const c of text) { if (isR(c)) r++; else if (isL(c)) l++ }
  return r + l === 0 ? fallback : r >= l * 0.4 ? 'rtl' : 'ltr'
}

export function createEngine(mupdf, bidi, fontData, marks) {
  let doc, fonts = {}, scanCache = new Map()

  // ---------- typing order <-> screen order ----------
  function levels(text, dir) { return bidi.getEmbeddingLevels(text, dir).levels }
  // text must hold one UTF-16 unit per entry; returns indices left to right
  function toVisual(text, dir) {
    const emb = bidi.getEmbeddingLevels(text, dir), idx = [...text].map((_, i) => i)
    for (const [a, b] of bidi.getReorderSegments(text, emb)) {
      const part = idx.slice(a, b + 1).reverse(); idx.splice(a, part.length, ...part)
    }
    return { idx, levels: emb.levels }
  }
  // items: glyph clusters left to right, each {c}. Returns them in typing order.
  function toLogical(items, dir, mirror = true) {
    const n = items.length, cls = items.map(x => x.c)
    const out = []
    const flip = x => mirror && MIR[x.c] ? { ...x, c: MIR[x.c] } : x
    if (dir === 'ltr') {
      for (let i = 0; i < n;) {
        if (!isR(cls[i])) { out.push(items[i++]); continue }
        let e = i
        for (let j = i; j < n && !isL(cls[j]); j++) if (isR(cls[j])) e = j
        out.push(...toLogical(items.slice(i, e + 1), 'rtl', mirror)); i = e + 1
      }
      return out
    }
    const spans = []
    for (let i = 0; i < n;) {
      const c = cls[i]
      const startsNum = isN(c) || (isET(c) && numAfter(i))
      if (!isL(c) && !startsNum) { spans.push([i, i, 0]); i++; continue }
      let e = i, hasL = isL(c)
      for (let j = i; j < n && !isR(cls[j]); j++) if (isL(cls[j])) { hasL = true; e = j } else if (hasL && isN(cls[j])) e = j
      if (!hasL) {
        for (;;) {
          if (e + 1 < n && (isN(cls[e + 1]) || isET(cls[e + 1]))) e++
          else if (e + 2 < n && /[.,:\/+\-\u00a0]/.test(cls[e + 1]) && isN(cls[e]) && isN(cls[e + 2])) e += 2
          else break
        }
      } else {
        let depth = 0
        for (let j = i; j <= e; j++) { if ('([{'.includes(cls[j])) depth++; if (')]}'.includes(cls[j])) depth-- }
        while (depth > 0 && ')]}'.includes(cls[e + 1] ?? ' ')) { e++; depth-- }
      }
      spans.push([i, e, hasL && startsNum ? 2 : 1]); i = e + 1
    }
    for (const [a, b, k] of spans.reverse()) {
      if (k === 0) out.push(flip(items[a]))
      else { if (k === 2) out.push({ c: LRM }); out.push(...items.slice(a, b + 1)) }
    }
    return out
    function numAfter(i) { while (i < n && isET(cls[i])) i++; return i < n && isN(cls[i]) }
  }

  // ---------- fonts already inside the PDF ----------
  const u16 = s => { let o = ''; for (let i = 0; i + 3 < s.length + 0; i += 4) o += String.fromCharCode(parseInt(s.substr(i, 4), 16)); return o }
  function parseToUnicode(txt) {
    const map = new Map(), hex = /<([0-9a-fA-F\s]*)>/g
    let bytes = 0
    const cs = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(txt)
    if (cs) { const m = /<([0-9a-fA-F]+)>/.exec(cs[1]); if (m) bytes = m[1].length / 2 }
    const put = (code, u) => { if (u && !map.has(u) && u !== '\ufffd') map.set(u, code) }
    for (const b of txt.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
      const h = [...b[1].matchAll(hex)].map(x => x[1].replace(/\s/g, ''))
      for (let i = 0; i + 1 < h.length; i += 2) put(parseInt(h[i], 16), u16(h[i + 1]))
    }
    for (const b of txt.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
      for (const m of b[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
        const a = parseInt(m[1], 16), z = Math.min(parseInt(m[2], 16), a + 65535)
        if (m[3]) { const u = u16(m[3]); for (let c = a; c <= z; c++) put(c, u.slice(0, -1) + String.fromCharCode(u.charCodeAt(u.length - 1) + c - a)) }
        else [...m[4].matchAll(hex)].forEach((x, i) => put(a + i, u16(x[1].replace(/\s/g, ''))))
      }
    return { map, bytes }
  }
  const num = (o, d = 0) => o && !o.isNull() && o.isNumber() ? o.asNumber() : d
  function readFont(dict) {
    const id = dict.isIndirect() ? dict.asIndirect() : 0
    if (!id) return null
    if (scanCache.has(id)) return scanCache.get(id)
    let r = null
    try {
      const sub = dict.get('Subtype').asName(), tu = dict.get('ToUnicode')
      const fd0 = sub === 'Type0' ? dict.get('DescendantFonts').get(0) : dict
      const fdesc = fd0.get('FontDescriptor'), base = dict.get('BaseFont')
      const nm = !base.isNull() ? base.asName() : !fdesc.isNull() && !fdesc.get('FontName').isNull() ? fdesc.get('FontName').asName() : ''
      r = { id, ref: dict, sub, name: nm.replace(/^[A-Z]{6}\+/, ''), map: null, bold: /bold|black|heavy|-700$/i.test(nm) || num(fdesc.get('FontWeight')) >= 600 || (sub === 'Type3' && num(fdesc.get('StemV')) > 120) }
      if (tu.isStream()) {
        const { map, bytes } = parseToUnicode(tu.readStream().asString()), w = new Map()
        let dw = 0
        if (sub === 'Type0') {
          const enc = dict.get('Encoding')
          if (enc.isName() && enc.asName() === 'Identity-H') {
            dw = num(fd0.get('DW'), 1000)
            const W = fd0.get('W')
            if (W.isArray()) for (let i = 0; i < W.length;) {
              const a = W.get(i).asNumber(), b = W.get(i + 1)
              if (b.isArray()) { for (let k = 0; k < b.length; k++) w.set(a + k, b.get(k).asNumber()); i += 2 }
              else { const v = W.get(i + 2).asNumber(); for (let k = a; k <= b.asNumber() && k < a + 65536; k++) w.set(k, v); i += 3 }
            }
            r.map = map; r.bytes = 2
          }
        } else {
          const f = num(dict.get('FirstChar')), W = dict.get('Widths')
          const k = sub === 'Type3' ? Math.abs(dict.get('FontMatrix').get(0).asNumber()) * 1000 : 1
          if (W.isArray()) for (let i = 0; i < W.length; i++) w.set(f + i, W.get(i).asNumber() * k)
          if (W.isArray()) { r.map = map; r.bytes = 1 }
        }
        r.width = c => (w.has(c) ? w.get(c) : dw) / 1000
      }
    } catch (e) { r = null }
    scanCache.set(id, r)
    return r
  }
  function pageFonts(page) {
    const seen = new Set(), list = []
    const visit = (res, depth) => {
      if (!res || res.isNull() || depth > 4) return
      const f = res.get('Font')
      if (f.isDictionary()) f.forEach(v => { const r = readFont(v); if (r && !seen.has(r.id)) { seen.add(r.id); list.push(r) } })
      const x = res.get('XObject')
      if (x.isDictionary()) x.forEach(v => { if (v.get('Subtype').toString() === '/Form') visit(v.get('Resources'), depth + 1) })
    }
    visit(page.getObject().getInheritable('Resources'), 0)
    return list
  }
  let allFonts = null
  function docFonts() {
    if (!allFonts) { const m = new Map(); for (let i = 0; i < Math.min(doc.countPages(), 60); i++) for (const f of pageFonts(doc.loadPage(i))) m.set(f.id, f); allFonts = [...m.values()] }
    return allFonts
  }
  function matchFont(list, name) {
    const t3 = /^Type3 \((\d+)/.exec(name)
    if (t3) return list.find(f => f.id === +t3[1])
    const n = name.replace(/^[A-Z]{6}\+/, '')
    return list.find(f => f.name === n) || list.find(f => f.name.startsWith(n) || n.startsWith(f.name) && f.name)
  }

  // ---------- reading lines ----------
  function textPaint(page) {
    const at = new Map(), rec = (text, ctm, fn) => text.walk({ showGlyph(font, t, gid, u) {
      const x = t[4] * ctm[0] + t[5] * ctm[2] + ctm[4], y = t[4] * ctm[1] + t[5] * ctm[3] + ctm[5], k = Math.round(x * 5) + ',' + Math.round(y * 5)
      if (!at.has(k)) at.set(k, {}); fn(at.get(k))
      const ch = u > 0 ? String.fromCodePoint(u) : ''
      if (isMark(ch)) at.marks.push({ c: ch, x, y, font: font.getName(), size: Math.hypot(t[0] * ctm[0] + t[1] * ctm[2], t[0] * ctm[1] + t[1] * ctm[3]), at: at.get(k) })
    } })
    at.marks = []
    const rgb = (cs, c) => { c = [...c]; return c.length === 1 ? [c[0], c[0], c[0]] : c.length === 4 ? [0, 1, 2].map(i => (1 - c[i]) * (1 - c[3])) : c.slice(0, 3) }
    try {
      const dev = new mupdf.Device({
        fillText(text, ctm, cs, col) { rec(text, ctm, g => { g.fill = rgb(cs, col) }) },
        strokeText(text, st, ctm) { const w = st.getLineWidth() * Math.hypot(ctm[0], ctm[1]); rec(text, ctm, g => { g.stroke = w }) }
      })
      page.run(dev, mupdf.Matrix.identity); dev.close()
    } catch (e) { console.warn('text paint', e) }
    return at
  }
  function readLines(pno) {
    const page = doc.loadPage(pno), list = pageFonts(page), chars = [], rules = [], paint = textPaint(page)
    page.toStructuredText('preserve-whitespace,vectors').walk({
      onVector(b) { if (b[3] - b[1] > 6) { rules.push([b[0], b[1], b[3]]); if (b[2] - b[0] > 3) rules.push([b[2], b[1], b[3]]) } },
      beginLine(b, w, dir) { this.ok = !w && dir[0] > 0.99 },
      onChar(c, o, font, size, q, col) {
        if (!this.ok || !c || c === '\ufffd' && !size) return
        const name = font.getName(), f = matchFont(list, name), pt = paint.get(Math.round(o[0] * 5) + ',' + Math.round(o[1] * 5)) || {}
        const sw = pt.fill && pt.stroke ? pt.stroke : 0 // outlined letters: simulated bold
        chars.push({ c: c === '\u00a0' ? ' ' : c, x: o[0], y: o[1], size, w: Math.abs(q[2] - q[0]), top: Math.min(q[1], q[3]), bot: Math.max(q[5], q[7]),
          col: sw ? pt.fill : [...col], sw: sw / size, fid: f && f.map ? f.id : 0, fname: f?.name || name, bold: !!sw || font.isBold() || !!f?.bold || /bold|black|heavy|-700$/i.test(name), serif: font.isSerif() })
      }
    })
    const letters = chars.filter(c => c.c.trim() && !isCtl(c.c))
    const pageDir = guessDir(letters.map(c => c.c).join(''), 'rtl')
    // rows by baseline; marks can sit off it, so they join afterwards
    const base = letters.filter(c => !isMark(c.c)).sort((a, b) => a.y - b.y), rows = []
    for (const c of base) {
      const r = rows.findLast(r => Math.abs(r.y - c.y) < 0.2 * Math.min(r.size, c.size))
      if (r) r.items.push(c); else rows.push({ y: c.y, size: c.size, items: [c] })
    }
    const lines = []
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x)
      // letters whose width got lost (vowelled clusters): measure up to the next glyph or space
      for (const c of r.items) if (c.w < 0.02 * c.size) {
        let nx = 1e9
        for (const o of chars) if (Math.abs(o.y - c.y) < 1 && o.x > c.x + 0.1 * c.size && o.x < nx) nx = o.x
        c.w = nx - c.x < 1.1 * c.size ? nx - c.x : 0.55 * c.size; c.lost = true
      }
      let seg = []
      const flush = () => { if (seg.length) lines.push(seg); seg = [] }
      for (const c of r.items) {
        const p = seg.at(-1)
        if (p) {
          if (p.c === c.c && Math.abs(p.x - c.x) < 0.12 * c.size) continue // doubled glyph used as fake bold
          if (c.x - (p.x + p.w) > 1.5 * Math.max(c.size, p.size)) flush()
        }
        seg.push(c)
      }
      flush()
    }
    // the text layer reports vowel points in the wrong place, so take them from the drawing itself where possible
    const pts = paint.marks.length ? paint.marks.map(m => { const f = matchFont(list, m.font); return { ...m, w: 0, col: m.at.fill || [0, 0, 0], fid: f?.map ? f.id : 0, fname: f?.name || m.font, bold: !!f?.bold } })
      : letters.filter(c => isMark(c.c))
    for (const m of pts) {
      let best, bd = 1e9
      for (const l of lines) for (const c of l) {
        const dy = Math.abs(c.y - m.y); if (dy > c.size * 0.8) continue
        const t = marks[m.fname]?.[c.c + m.c]
        const d = t ? Math.abs(c.x + t[0] / 1000 * c.size - m.x) + Math.abs(c.y - t[1] / 1000 * c.size - m.y) : Math.min(Math.abs(c.x - m.x), Math.abs(c.x + c.w / 2 - (m.x + m.w / 2))) + dy * 2
        if (isR(c.c) && d < bd) { bd = d; best = c }
      }
      if (best && bd < best.size * 1.5 && !best.marks?.some(o => o.c === m.c)) (best.marks ||= []).push({ ...m, at: null, mk: best.lost ? null : [(m.x - best.x) / best.size, (m.y - best.y) / best.size] })
    }
    const res = lines.map(seg => {
      const vis = []
      seg.forEach((c, i) => {
        const nx = seg[i + 1], gap = nx ? nx.x - (c.x + c.w) : 0
        const it = { ...c, adv: c.w / c.size }
        if (nx && Math.abs(gap) < 0.14 * c.size) it.adv = (nx.x - c.x) / c.size
        vis.push(it)
        if (nx && gap >= (c.lost || nx.lost ? 0.45 : 0.14) * c.size) vis.push({ ...c, c: ' ', marks: null, adv: gap / c.size, gap: true })
      })
      const raw = vis.map(v => v.c).join(''), dir = guessDir(raw, pageDir)
      const op = raw.search(/[(\[]/), cl = raw.search(/[)\]]/)
      // some producers store mirrored brackets by meaning, not by shape
      const byMeaning = op >= 0 && cl >= 0 && cl < op
      if (byMeaning && dir === 'ltr') for (const v of vis) v.c = MIR[v.c] || v.c
      const logical = toLogical(vis, dir, !byMeaning).flatMap(v => v.marks ? [v, ...v.marks] : [v])
      const x0 = seg[0].x, last = seg.at(-1), x1 = last.x + last.w
      const size = Math.max(...seg.map(c => c.size))
      return { pno, dir, chars: logical, text: logical.map(c => c.c).join(''), x0, x1, y: seg[0].y, size,
        top: Math.min(...seg.map(c => c.top)), bot: Math.max(...seg.map(c => c.bot)), col: seg[0].col, bold: seg.filter(c => c.bold).length > seg.length / 2,
        fname: seg[0].fname, serif: seg[0].serif }
    })
    const b = page.getBounds(), L = Math.min(...res.map(l => l.x0)), R = Math.max(...res.map(l => l.x1))
    for (const l of res) {
      const near = o => o !== l && Math.abs(o.x0 - l.x0) < 2 && Math.abs(o.x1 - l.x1) < 2 && Math.abs(o.y - l.y) < 2.6 * l.size
      const mid = (l.x0 + l.x1) / 2, pm = (b[0] + b[2]) / 2
      const alone = !res.some(o => o !== l && Math.abs(o.y - l.y) < l.size * 0.5)
      const at = rules.filter(q => q[1] <= l.y - l.size * 0.3 && q[2] >= l.y - l.size * 0.3).map(q => q[0])
      const lb = Math.max(...at.filter(x => x <= l.x0 + 1)), rb = Math.min(...at.filter(x => x >= l.x1 - 1))
      l.cell = isFinite(lb) && isFinite(rb) && [lb + 2, rb - 2]
      l.margins = [L, R]
      l.align = l.x1 - l.x0 > (R - L) * 0.6 && res.some(near) ? 'justify'
        : alone && Math.abs(mid - pm) < 4 && l.x0 - L > 12 && R - l.x1 > 12 ? 'center' : l.dir === 'rtl' ? 'right' : 'left'
    }
    return res.sort((a, b) => a.y - b.y || b.x1 - a.x1)
  }

  // ---------- applying an edit ----------
  const ourFont = (key, bold) => fonts[`${key}-${bold ? 700 : 400}`]
  function pickFont(line) {
    const n = (line?.fname || '').toLowerCase()
    if (/david/.test(n)) return 'david'
    if (/frank|narkis/.test(n)) return 'frank'
    if (/times|tinos|serif(?!.*sans)|georgia|cambria|garamond/.test(n) && !/sans/.test(n)) return 'tinos'
    if (/heebo|roboto|assistant|rubik|opensans|open sans/.test(n)) return 'heebo'
    return line?.serif && !/^type3/.test(n) ? 'tinos' : 'arimo'
  }
  // keep the look of characters that did not change; new ones copy their neighbour
  function mergeStyles(old, text) {
    const a = old.map(c => c.c), b = text.split('')
    let p = 0, s = 0
    while (p < a.length && p < b.length && a[p] === b[p]) p++
    while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++
    return b.map((c, i) => {
      if (i < p) return old[i]
      if (i >= b.length - s) return old[a.length - (b.length - i)]
      const src = old[Math.min(p, a.length - 1 - s)] ?? old[p - 1] ?? old[0]
      const donor = src?.fid || src?.size ? src : old.find(o => o.size)
      return { ...donor, c, adv: null, mk: null, marks: null, gap: false }
    })
  }
  function encodeOwn(font, c) { return font.f.encodeCharacter(c.codePointAt(0)) }

  // ed: {text, dir, align, size, bold, color, font('' = keep), x, y}
  function layoutLine(line, chars, ed, dir, pool) {
    const text = chars.map(c => c.c).join('')
    if (!text) return { glyphs: [], w: 0 }
    const { idx, levels: lv } = toVisual(text, dir), k = ed.size / (line?.size || ed.size)
    const shown = i => lv[i] & 1 && MIR[text[i]] ? MIR[text[i]] : text[i]
    // reuse the document's own font; a word with a letter it lacks goes to the look-alike font as a whole
    const orig = [], keep = new Array(text.length).fill(!ed.font && !!line && ed.bold === line.bold)
    let a = 0, all = true
    for (let i = 0; i <= text.length; i++) if (i === text.length || text[i] === ' ') {
      let ok = keep[a] ?? true
      for (let j = a; j < i && ok; j++) {
        const c = chars[j], ch = shown(j)
        if (isCtl(ch) || MIR[ch]) continue
        const own = pool.get(c.fid)
        let f = own?.map.has(ch) ? own : null
        if (!f && own?.name) for (const o of pool.values()) if (o.name === own.name && o.bold === own.bold && o.map.has(ch)) { f = o; break }
        if (!f || (isMark(ch) && !c.mk)) ok = false
        else orig[j] = f
      }
      if (i > a) {
        keep.fill(ok, a, i); all &&= ok
        // PDFs often mislabel mirrored brackets, so always draw those from our own font
        for (let j = a; j < i; j++) if (MIR[text[j]]) keep[j] = false
      }
      a = i + 1
    }
    const key = ed.font || pickFont(line), glyphs = []
    const styleOf = c => ({ size: (c.size || ed.size) * k, col: ed.color || c.col || [0, 0, 0], sw: c.sw })
    let x = 0
    const advOf = (i) => {
      const c = chars[i], st = styleOf(c), ch = shown(i)
      if (ch === ' ') return (c.adv ? Math.min(c.adv, 1.5) : 0.26) * st.size
      if (keep[i]) {
        return (c.adv ?? orig[i].width(orig[i].map.get(ch))) * st.size
      }
      const f = ourFont(key, line && ed.bold === line.bold ? (c.bold ?? ed.bold) : ed.bold)
      return f.f.advanceGlyph(encodeOwn(f, ch)) * st.size
    }
    for (const i of idx) {
      const c = chars[i], ch = shown(i)
      if (isCtl(ch) || isMark(ch)) continue
      const st = styleOf(c), w = advOf(i)
      if (ch !== ' ') {
        if (keep[i]) glyphs.push({ x, y: 0, pdf: orig[i], code: orig[i].map.get(ch), ...st })
        else {
          const f = ourFont(key, line && ed.bold === line.bold ? (c.bold ?? ed.bold) : ed.bold), g = encodeOwn(f, ch)
          glyphs.push({ x, y: 0, own: f, code: g, ...st })
        }
        for (let j = i + 1; j < text.length && isMark(text[j]); j++) {
          if (keep[i]) glyphs.push({ x: x + chars[j].mk[0] * st.size, y: chars[j].mk[1] * st.size, pdf: orig[j], code: orig[j].map.get(text[j]), ...st })
          else {
            const f = glyphs.at(-1).own, t = marks[f.key]?.[text[i] + text[j]] || [0, 0]
            glyphs.push({ x: x + t[0] / 1000 * st.size, y: -t[1] / 1000 * st.size, own: f, code: encodeOwn(f, text[j]), ...st, own: f })
          }
        }
      }
      glyphs.push({ sp: ch === ' ', x }) // marks where spaces are, for justification
      x += w
    }
    return { glyphs, w: x, kept: all }
  }

  function pixels(pno, rect) {
    const page = doc.loadPage(pno), pm = page.toPixmap([1, 0, 0, 1, 0, 0], mupdf.ColorSpace.DeviceRGB, false, true)
    const W = pm.getWidth(), H = pm.getHeight(), s = pm.getStride(), d = pm.getPixels(), b = page.getBounds(), out = []
    const X0 = Math.max(0, Math.floor(rect[0] - b[0])), X1 = Math.min(W - 1, Math.ceil(rect[2] - b[0]))
    for (let y = Math.max(0, Math.floor(rect[1] - b[1])); y <= Math.min(H - 1, Math.ceil(rect[3] - b[1])); y++)
      for (let x = X0; x <= X1; x++) out.push(d[y * s + x * 3], d[y * s + x * 3 + 1], d[y * s + x * 3 + 2])
    pm.destroy?.()
    return out
  }

  // Paint for hiding words that are part of a picture: the paper around them, blended across, so shadows and tints survive.
  function paper(pno, line) {
    const S = 2, b = doc.loadPage(pno).getBounds(), pm = doc.loadPage(pno).toPixmap([S, 0, 0, S, 0, 0], mupdf.ColorSpace.DeviceRGB, false, true)
    const W = pm.getWidth(), H = pm.getHeight(), st = pm.getStride(), d = pm.getPixels(), z = line.size * S
    const cx = v => Math.max(0, Math.min(W - 1, Math.round(v))), cy = v => Math.max(0, Math.min(H - 1, Math.round(v)))
    let x0 = cx((line.x0 - b[0]) * S), x1 = cx((line.x1 - b[0]) * S)
    const base = (line.y - b[1]) * S, y0 = cy(base - z * 0.92), y1 = cy(base + z * 0.27)
    const px = (x, y) => { const i = y * st + x * 3; return [d[i], d[i + 1], d[i + 2]] }, far = (p, q) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2])
    const hist = new Map()
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const p = px(x, y), k = p.map(v => v >> 4).join(), h = hist.get(k) || [0, 0, 0, 0]; h[0]++; for (let i = 0; i < 3; i++) h[i + 1] += p[i]; hist.set(k, h) }
    const m = [...hist.values()].sort((p, q) => q[0] - p[0])[0], bg = [1, 2, 3].map(i => m[i] / m[0])
    let max = 0; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) max = Math.max(max, far(px(x, y), bg))
    const sum = [0, 0, 0, 0]
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const p = px(x, y); if (far(p, bg) > max * 0.72) { sum[0]++; for (let i = 0; i < 3; i++) sum[i + 1] += p[i] } }
    const ink = max > 60 && sum[0] ? [1, 2, 3].map(i => sum[i] / sum[0] / 255) : null
    // letters the reader missed at either end touch the words, so grow over them, but stop at a ruled line
    const top = cy(base - z * 0.8), low = cy(base + z * 0.05)
    const inky = x => { let n = 0; for (let y = top; y <= low; y++) if (far(px(x, y), bg) > max * 0.45) n++; return n > (low - top) * 0.97 ? -1 : n > 0 }
    const grow = (x, dir) => { let edge = x, gap = 0; for (let q = x + dir; q > 0 && q < W - 1 && gap < z * 0.22 && Math.abs(q - x) < z * 4; q += dir) { const v = inky(q); if (v === -1) break; if (v) { edge = q; gap = 0 } else gap++ } return edge }
    x0 = Math.max(0, grow(x0, -1) - 2); x1 = Math.min(W - 1, grow(x1, 1) + 2)
    const w = x1 - x0 + 1, h = y1 - y0 + 1
    // for each column, the paper colour just above and just below; medians ignore stray ink
    const edge = rows => {
      const raw = []; for (let x = x0; x <= x1; x++) { const c = rows.map(y => px(x, cy(y))).sort((p, q) => far(p, bg) - far(q, bg)); raw.push(c[0]) }
      const R = Math.max(3, Math.round(z * 0.8)), out = []
      for (let i = 0; i < w; i++) { const win = []; for (let j = Math.max(0, i - R); j <= Math.min(w - 1, i + R); j += 2) win.push(raw[j]); out.push([0, 1, 2].map(k => win.map(p => p[k]).sort((p, q) => p - q)[win.length >> 1])) }
      return out
    }
    const A = edge([y0, y0 - 1, y0 - 2, y0 + 1]), B = edge([y1, y1 + 1, y1 + 2, y1 - 1])
    pm.destroy?.()
    const o = new Uint8Array(w * h * 3)
    for (let y = 0; y < h; y++) { const t = h > 1 ? y / (h - 1) : 0; for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) o[(y * w + x) * 3 + k] = A[x][k] * (1 - t) + B[x][k] * t }
    return { ink, img: { px: o, w, h }, rect: [x0 / S + b[0], y0 / S + b[1], (x1 + 1) / S + b[0], (y1 + 1) / S + b[1]] }
  }

  // Put words read from a picture onto the page as invisible text, so they can be tapped, edited and searched like any other.
  // rows: [{ y, bold, words: [{ text, x0, x1, h }] }] in page units
  function addWords(pno, rows) {
    doc.beginOperation('Read text')
    try {
      const page = doc.loadPage(pno), pobj = page.getObject(), m = mupdf.Matrix.invert(page.getTransform()), n = v => (+v.toFixed(4)).toString()
      const pt = (x, y) => [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]], used = new Map()
      let out = 'q 3 Tr\n'
      for (const r of rows) {
        const f = ourFont('arimo', r.bold), adv = c => f.f.advanceGlyph(encodeOwn(f, c)), has = c => encodeOwn(f, c) > 0
        const ws = r.words.map(w => { const text = [...w.text].filter(c => c.length === 1 && !isMark(c) && has(c)).join(''); return { ...w, text, nat: [...text].reduce((s, c) => s + adv(c), 0) } }).filter(w => w.text)
        if (!ws.length) continue
        const hs = ws.map(w => w.h).sort((a, b) => a - b), h = hs[hs.length >> 1]
        const size = Math.min(h * 1.9, Math.max(h * 0.95, ws.reduce((s, w) => s + w.x1 - w.x0, 0) / ws.reduce((s, w) => s + w.nat, 0)))
        used.set(f.res, f.ref)
        for (const w of ws) {
          const dir = guessDir(w.text), { idx, levels: lv } = toVisual(w.text, dir)
          const sq = Math.min(1, (w.x1 - w.x0) / (w.nat * size)) // never wider than the word, so the gaps stay
          let x = w.x0 + (w.x1 - w.x0 - w.nat * size * sq) / 2
          for (const i of idx) {
            const c = lv[i] & 1 && MIR[w.text[i]] ? MIR[w.text[i]] : w.text[i], [px, py] = pt(x, r.y)
            out += `BT /${f.res} 1 Tf ${[size * sq * m[0], size * sq * m[1], -size * m[2], -size * m[3], px, py].map(n).join(' ')} Tm <${encodeOwn(f, c).toString(16).padStart(4, '0')}> Tj ET\n`
            x += adv(c) * size * sq
          }
        }
      }
      append(pobj, out + 'Q\n', used); doc.endOperation()
    } catch (e) { doc.abandonOperation(); throw e }
  }
  function addPicture({ px, w, h }) { // written by hand, as addImage does not survive undo history
    const d = doc.newDictionary(), name = v => doc.newName(v)
    d.put('Type', name('XObject')); d.put('Subtype', name('Image')); d.put('Width', w); d.put('Height', h); d.put('ColorSpace', name('DeviceRGB')); d.put('BitsPerComponent', 8)
    return doc.addStream(px, d)
  }
  function append(pobj, out, used, images = {}) {
    let res = pobj.get('Resources')
    if (res.isNull()) { res = pobj.getInheritable('Resources'); if (res.isNull()) res = doc.newDictionary(); pobj.put('Resources', res); res = pobj.get('Resources') }
    if (!res.get('Font').isDictionary()) res.put('Font', doc.newDictionary())
    for (const [id, ref] of used) res.get('Font').put(id, ref)
    for (const id in images) { if (!res.get('XObject').isDictionary()) res.put('XObject', doc.newDictionary()); res.get('XObject').put(id, images[id]) }
    const st = doc.addStream(out, {}), con = pobj.get('Contents')
    if (con.isArray()) con.push(st)
    else { const arr = doc.newArray(); if (!con.isNull()) arr.push(con); arr.push(st); pobj.put('Contents', arr) }
  }

  function apply(line, ed) {
    const pno = line?.pno ?? ed.pno
    const page0 = doc.loadPage(pno), pool = new Map(pageFonts(page0).filter(f => f.map).map(f => [f.id, f]))
    for (const f of docFonts()) if (f.map && !pool.has(f.id)) pool.set(f.id, f)
    doc.beginOperation('Edit text')
    try {
      const page = doc.loadPage(pno), pobj = page.getObject()
      let cover = null
      const rect = line ? [line.x0, line.top, line.x1, line.bot] : null
      const before = line && pixels(pno, rect)
      const an = page.createAnnotation('Redact')
      if (line) {
        const h = line.y - line.size * 0.28
        an.setRect([line.x0 + 0.05, h - line.size * 0.04, line.x1 - 0.05, h + line.size * 0.04])
      } else { const b = page.getBounds(); an.setRect([b[0] - 50, b[1] - 50, b[0] - 49, b[1] - 49]) }
      for (const c of line?.chars || []) if (c.mk) { // vowel points have no width, so each gets its own box
        const a2 = page.createAnnotation('Redact'), hy = c.y - c.size * 0.28
        a2.setRect([c.x - 0.4, hy - 0.5, c.x + 0.4, hy + 0.5])
      }
      page.applyRedactions(false, 0, 0, 0)
      if (line) {
        const after = pixels(pno, rect)
        let diff = 0; for (let i = 0; i < after.length; i++) if (Math.abs(after[i] - before[i]) > 24) diff++
        if (!diff && before.length) { // the words are part of a scan: paint over them with the paper colour
          cover = paper(pno, line)
          if (!ed.color && cover.ink) ed = { ...ed, color: cover.ink }
        }
      }
      // page space -> PDF user space
      const m = mupdf.Matrix.invert(page.getTransform()), n = v => (+v.toFixed(4)).toString()
      const pt = (x, y) => [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]]
      let out = 'q\n'
      const tag = cover ? doc.countObjects() : 0
      if (cover) {
        const c = cover.rect, o = pt(c[0], c[3]), u = pt(c[2], c[3]), v = pt(c[0], c[1])
        out += `q ${[u[0] - o[0], u[1] - o[1], v[0] - o[0], v[1] - o[1], o[0], o[1]].map(n).join(' ')} cm /HEpaper${tag} Do Q\n`
      }
      const used = new Map(), info = { kept: true, squeezed: 1, picture: !!cover }
      const paras = ed.text.replace(/\r/g, '').split('\n')
      const old = line ? line.chars : []
      if (ed.text.trim()) paras.forEach((t, li) => {
        const chars = line ? mergeStyles(paras.length === 1 ? old : li ? old.slice(-1) : old, t) : t.split('').map(c => ({ c }))
        const dir = ed.dir, L = layoutLine(line, chars, ed, dir, pool)
        if (!L.kept) info.kept = false
        const x0 = line ? line.x0 : ed.x, x1 = line ? line.x1 : ed.x
        const [ml, mr] = line?.margins || [0, 0], b = page.getBounds()
        const lo = line?.cell ? line.cell[0] : Math.min(line ? ml : b[2], b[0] + 18), hi = line?.cell ? line.cell[1] : Math.max(line ? mr : 0, b[2] - 18)
        let sc = 1, extra = 0, x
        let al = ed.align
        if (al === 'justify') {
          const spaces = L.glyphs.filter(g => g.sp).length, want = x1 - x0, slack = want - L.w
          if (li === paras.length - 1 && spaces && slack > -want * 0.03 && slack < want * 0.12) extra = slack / spaces
          else if (slack < 0 && slack > -want * 0.12) sc = want / L.w
          else al = dir === 'rtl' ? 'right' : 'left'
        }
        const room = al === 'right' ? x1 - lo : al === 'left' ? hi - x0 : al === 'center' ? 2 * Math.min((x0 + x1) / 2 - lo, hi - (x0 + x1) / 2) : 1e9
        if (L.w > room) sc = room / L.w
        info.squeezed = Math.min(info.squeezed, sc)
        const W = L.w * sc
        x = al === 'right' ? x1 - W : al === 'center' ? (x0 + x1 - W) / 2 : x0
        const y = (line ? line.y : ed.y) + li * ed.size * 1.3
        let push = 0
        // squeeze letters only down to 88%, then shrink the whole line
        for (const g of L.glyphs) {
          if (g.sp !== undefined) { if (g.sp) push += extra; continue }
          const id = g.own ? g.own.res : 'OF' + g.pdf.id
          used.set(id, g.own ? g.own.ref : g.pdf.ref)
          const sy = sc < 0.88 ? sc / 0.88 : 1
          const [px, py] = pt(x + g.x * sc + push, y + g.y * sy), S = g.size
          const a = [S * sc * m[0], S * sc * m[1], -S * sy * m[2], -S * sy * m[3]]
          const hex = g.code.toString(16).padStart((g.own ? 2 : g.pdf.bytes) * 2, '0')
          out += `BT /${id} 1 Tf ${g.sw && g.pdf ? `2 Tr ${n(g.sw * S)} w ${g.col.map(n).join(' ')} RG` : '0 Tr'} ${g.col.map(n).join(' ')} ${g.col.length === 1 ? 'g' : g.col.length === 4 ? 'k' : 'rg'} ${a.map(n).join(' ')} ${n(px)} ${n(py)} Tm <${hex}> Tj ET\n`
        }
      })
      out += 'Q\n'
      append(pobj, out, used, cover ? { ['HEpaper' + tag]: addPicture(cover.img) } : {})
      doc.endOperation()
      return info
    } catch (e) { doc.abandonOperation(); throw e }
  }

  function setup() {
    fonts = {}; scanCache = new Map(); allFonts = null
    for (const k in fontData) {
      const f = new mupdf.Font(k, fontData[k])
      fonts[k] = { f, key: k, ref: doc.addFont(f), res: 'HE' + k.replace(/\W/g, '') }
    }
    doc.enableJournal()
  }
  return {
    open(bytes, password) {
      const d = mupdf.Document.openDocument(bytes, 'application/pdf')
      if (d.needsPassword()) { if (!password) return 'password'; if (!d.authenticatePassword(password)) return 'wrong' }
      doc = d; setup(); return 'ok'
    },
    blank(w = 595, h = 842) { doc = new mupdf.PDFDocument(); doc.insertPage(-1, doc.addPage([0, 0, w, h], 0, doc.newDictionary(), '')); setup() },
    // pics: [{ bytes, w, h }] become pages no larger than A4, in the picture's own shape
    fromPictures(pics) {
      const d = new mupdf.PDFDocument()
      for (const p of pics) {
        const [a, b] = p.w > p.h ? [842, 595] : [595, 842], k = Math.min(a / p.w, b / p.h), w = p.w * k, h = p.h * k
        const im = d.addImage(new mupdf.Image(p.bytes)), res = d.newDictionary(), xo = d.newDictionary(); xo.put('Pic', im); res.put('XObject', xo)
        d.insertPage(-1, d.addPage([0, 0, w, h], 0, res, `q ${w} 0 0 ${h} 0 0 cm /Pic Do Q`))
      }
      doc = d; setup()
    },
    addWords,
    count: () => doc.countPages(),
    bounds: i => doc.loadPage(i).getBounds(),
    readLines, apply, pickFont,
    render(i, scale) {
      const pm = doc.loadPage(i).toPixmap([scale, 0, 0, scale, 0, 0], mupdf.ColorSpace.DeviceRGB, true, true)
      const r = { w: pm.getWidth(), h: pm.getHeight(), px: new Uint8ClampedArray(pm.getPixels()) }; pm.destroy?.(); return r
    },
    canUndo: () => doc.canUndo(), canRedo: () => doc.canRedo(),
    undo() { doc.undo() }, redo() { doc.redo() },
    save() { // work on a copy: cleaning removes the old words for good but renumbers the file
      const copy = mupdf.Document.openDocument(doc.saveToBuffer('encrypt=none').asUint8Array().slice(), 'application/pdf')
      return copy.saveToBuffer('garbage=3,compress').asUint8Array().slice()
    },
    _toVisual: toVisual, _toLogical: toLogical
  }
}
