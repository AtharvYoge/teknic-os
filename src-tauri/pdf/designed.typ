// TEKNIC OS commercial document laid out from a Document Designer design (free base).
// The Rust host validated the design and turned it into `d.designPlan` (src/design/plan.rs, which
// documents the flow rule). Every value is preformatted text; nothing is calculated here.
// Documents without a design, and the unmodified Classic design, use document.typ instead.

#let d = json("/data.json")
#let plan = d.designPlan
#let m = plan.margins
#let muted = luma(90)
#let rule = 0.5pt + luma(165)

#set document(title: d.title + " " + d.number, author: d.issuer.name)
#set text(font: ("Noto Sans", "Noto Sans Devanagari"), size: 8.5pt, lang: d.language, fallback: false, hyphenate: false)
#set par(leading: 0.5em, spacing: 0.7em, justify: false)
#set table(stroke: rule, inset: (x: 4pt, y: 3.5pt))

#let lines(items) = if items.len() > 0 { items.join(linebreak()) }
#let label(body) = text(size: 7.5pt, fill: muted, body)
#let dash-of(name) = if name == "dashed" { "dashed" } else if name == "dotted" { "dotted" } else { "solid" }
#let stroke-of(s) = if s == none { none } else { (paint: rgb(s.fill), thickness: s.widthPt * 1pt, dash: dash-of(s.dash)) }
#let align-of(a) = if a == "center" { center } else if a == "right" { right } else { left }

// ---- Rich text -------------------------------------------------------------------------------
#let run(r) = {
  let body = if r.at("page", default: none) == "number" {
    context counter(page).display()
  } else if r.at("page", default: none) == "count" {
    context str(counter(page).final().first())
  } else { r.text }
  let body = text(
    font: (r.font, "Noto Sans", "Noto Sans Devanagari"), size: r.size * 1pt, weight: if r.bold { "bold" } else { "regular" },
    style: if r.italic { "italic" } else { "normal" }, fill: rgb(r.fill), tracking: r.tracking * 1pt, body,
  )
  let body = if r.sup { super(typographic: false, body) } else if r.sub { sub(typographic: false, body) } else { body }
  let body = if r.underline { underline(body) } else { body }
  let body = if r.strike { strike(body) } else { body }
  if r.highlight != none { highlight(fill: rgb(r.highlight), body) } else { body }
}

// Line height 1 is the body leading (0.65em); markers sit in a fixed 5 mm column.
#let rich(paragraphs, scale: 1.0) = {
  for p in paragraphs {
    let body = {
      set par(justify: p.align == "justify", leading: 0.65em * p.leading)
      set text(size: 8.5pt * scale)
      set align(align-of(p.align))
      for r in p.runs { run((..r, size: r.size * scale)) }
    }
    block(above: p.above * 1pt, below: p.below * 1pt, spacing: 0pt, pad(left: p.indentMm * 1mm,
      if p.marker != none { grid(columns: (5mm, 1fr), p.marker, body) } else { body }))
  }
}

// ---- Data-bound blocks -----------------------------------------------------------------------
#let heading-or(item, fallback) = {
  let h = item.data.at("heading", default: none)
  if h != none { rich(h) } else { fallback }
}

#let party(item, p) = [
  #heading-or(item, label(upper(p.heading))) \
  #text(weight: "bold", p.name)
  #if p.lines.len() > 0 [ \ #lines(p.lines)]
]

#let column-label(c, key) = c.at(if key == "no" { "no" } else { key })
#let items-table(item) = {
  let cols = item.data.columns
  let c = d.columns
  let fill = item.style.at("headerFill", default: none)
  let zebra = item.data.at("zebra", default: false)
  let border = item.data.at("borderStyle", default: "solid")
  table(
    columns: cols.map(k => if k.width == 0 { auto } else { k.width * 1fr }),
    stroke: (paint: luma(165), thickness: 0.5pt, dash: dash-of(border)),
    fill: (x, y) => if y == 0 and fill != none { rgb(fill) } else if zebra and calc.even(y) and y > 0 { luma(245) },
    align: (x, y) => if cols.at(x).key in ("quantity", "rate", "discount", "taxable", "gst", "amount") { right } else { left },
    table.header(..cols.map(k => text(weight: "bold", c.at(k.key)))),
    ..d.lines.map(l => cols.map(k => if k.key == "description" {
      [#text(weight: "bold", l.name)#if l.description != "" [ \ #text(size: 7.5pt, fill: muted, l.description)]]
    } else { l.at(k.key) })).flatten(),
  )
}

// Marked text (Spiral/Slicer): a plain string, or runs checked by the host (pdf/marks.rs).
#let runs(v) = if type(v) == str { v } else {
  v.map(r => if r.mark == "highlight" { highlight(fill: rgb("#ffd702"), r.text) }
    else if r.mark == "bold" { text(weight: "bold", r.text) } else { r.text }).join()
}
#let spiral = d.at("spiral", default: none)
#let full = spiral == none or not spiral.basicOnly

#let block-of(item) = {
  let k = item.kind
  if k == "logoEnglish" or k == "logoMarathi" {
    let path = item.data.at("path", default: none)
    let paths = d.at("logoPaths", default: ())
    let src = if path != none { path } else if item.data.logo < paths.len() { paths.at(item.data.logo) }
    if src != none { image(src, width: 100%, height: 100%, fit: "contain") }
  } else if k == "companyInfo" [
    #text(size: item.style.size * 14 / 8.5 * 1pt, weight: "bold", d.issuer.name)
    #if d.issuer.tradeName != none [ \ #d.issuer.tradeName]
    #if d.issuer.at("legalName", default: none) != none [ \ #text(size: 7.5pt, fill: muted, d.issuer.legalName)]
    #if d.issuer.tagline != none [ \ #text(fill: muted, d.issuer.tagline)]
    #v(2pt)
    #text(size: 7.5pt, lines(d.issuer.lines))
  ] else if k == "docMeta" {
    heading-or(item, text(size: item.style.size * 13 / 8.5 * 1pt, weight: "bold", d.title))
    linebreak()
    text(weight: "bold", d.number)
    linebreak()
    d.date
    table(columns: (auto, 1fr), stroke: none, inset: (x: 0pt, y: 1.5pt), column-gutter: 6pt,
      ..d.meta.map(r => (label(r.label), r.value)).flatten())
  } else if k == "billTo" { party(item, d.billTo) }
  else if k == "shipTo" { party(item, d.shipTo) }
  else if k == "kindAttn" {
    if spiral != none [
      #if spiral.at("machine", default: none) != none [#box(stroke: 0.6pt, inset: (x: 5pt, y: 3pt))[#label(spiral.machine.label) #text(weight: "bold", runs(spiral.machine.value))] \ ]
  #if spiral.kindAttn != none [#label(spiral.kindAttn.label) #text(weight: "bold", runs(spiral.kindAttn.value)) \ ]
      #if spiral.intro != none [#spiral.intro]
    ]
  } else if k == "itemsTable" {
    if spiral == none { items-table(item) }
  } else if k == "spiralSpecTable" {
    if spiral != none {
      heading-or(item, align(center, text(size: 10pt, weight: "bold", spiral.heading)))
      table(
        columns: (auto, 1fr, 1fr),
        table.header(..(spiral.columns.no, spiral.columns.description, spiral.columns.type).map(h => text(weight: "bold", h))),
        ..spiral.rows.map(r => (r.no, runs(r.description), runs(r.type))).flatten(),
        table.cell(colspan: 3, text(weight: "bold", spiral.basicCost.label + " : " + spiral.basicCost.value)),
        ..if spiral.note != none { (table.cell(colspan: 3, [#text(weight: "bold", spiral.note.label) \ #runs(spiral.note.text)]),) },
      )
    }
  } else if k == "totals" {
    if full { align(right, table(columns: (auto, auto), stroke: none, align: (left, right), inset: (x: 4pt, y: 2pt),
      ..d.totals.map(r => if r.strong { (text(weight: "bold", r.label), text(weight: "bold", r.value)) } else { (r.label, r.value) }).flatten())) }
  } else if k == "amountInWords" {
    if full [#heading-or(item, label(d.amountInWords.label)) \ #text(weight: "bold", d.amountInWords.value)]
  } else if k == "hsnSummary" {
    if full {
      block(sticky: true, below: 3pt, heading-or(item, text(weight: "bold", d.taxSummary.title)))
      table(
        columns: range(d.taxSummary.headers.len()).map(_ => 1fr),
        align: (x, y) => if x == 0 { left } else { right },
        table.header(..d.taxSummary.headers.map(h => text(weight: "bold", h))),
        ..d.taxSummary.rows.flatten(),
      )
      [#label(d.taxSummary.words.label) \ #d.taxSummary.words.value]
      if d.advances != none {
        block(sticky: true, below: 3pt, text(weight: "bold", d.advances.title))
        table(columns: (auto, 1fr, auto), align: (x, y) => if x == 2 { right } else { left },
          table.header(..d.advances.headers.map(h => text(weight: "bold", h))), ..d.advances.rows.flatten())
      }
    }
  } else if k == "bankDetails" {
    if d.bank != none {
      heading-or(item, text(weight: "bold", d.bank.title))
      table(columns: (auto, 1fr), stroke: none, inset: (x: 0pt, y: 1.5pt), column-gutter: 6pt,
        ..d.bank.rows.map(r => (label(r.label), r.value)).flatten())
    }
  } else if k == "notes" {
    for s in d.sections {
      block(sticky: true, below: 2pt, text(weight: "bold", s.title))
      block(breakable: true, width: 100%, s.text)
    }
  } else if k == "termsQr" {
    let qr = d.at("termsQr", default: none)
    if qr != none { align(right, stack(dir: ttb, spacing: 2pt,
      align(center, text(size: 7.5pt, weight: "bold", qr.above)),
      box(stroke: 0.8pt + black, fill: white, inset: 0.8pt, outset: -0.4pt, image(d.termsQrPath, width: d.termsQrSizeMm * 1mm)),
      align(center, text(size: 7.5pt, qr.below)))) }
  } else if k == "signature" {
    align(right)[
      #text(weight: "bold", d.signatory.forCompany)
      #v(1fr)
      #if d.signatory.name != none [#d.signatory.name \ ]
      #if d.signatory.designation != none [#d.signatory.designation \ ]
      #let cap = item.data.at("caption", default: none)
      #if cap != none { rich(cap) } else { label(d.signatory.label) }
    ]
  } else if k == "text" {
    let ps = item.data.paragraphs
    let fit = item.data.at("fit", default: none)
    if fit == none { rich(ps) } else {
      // Shrink to fit: the largest scale (0.5 pt steps of the base size) whose text fits the box
      // height and the line limit. Deterministic, so the editor computes the same scale.
      layout(size => {
        let base = item.style.size
        let limit = calc.min(size.height, fit.maxLines * base * 1.0pt * (1 + 0.65 * item.style.leading) + 0.01pt)
        let steps = range(0, calc.max(1, int((base - fit.minSize) * 2) + 1))
        let scale = steps.map(i => (base - i * 0.5) / base).find(s => measure(block(width: size.width, rich(ps, scale: s))).height <= limit)
        rich(ps, scale: if scale == none { fit.minSize / base } else { scale })
      })
    }
  } else if k == "image" {
    let path = item.data.at("path", default: none)
    if path != none {
      let f = item.data.fit
      image(path, width: 100%, height: if f == "original" { auto } else { 100% }, fit: if f == "fill" { "cover" } else { "contain" })
    }
  } else if k == "line" or k == "divider" {
    let s = item.data.at("stroke", default: none)
    line(length: 100%, stroke: if s == none { 0.8pt + black } else { stroke-of(s) })
  }
}

// ---- Element boxes ---------------------------------------------------------------------------
#let styled(item, height: auto) = {
  let s = item.style
  let shape = item.kind == "rectangle" and item.data.at("stroke", default: none) != none
  let body = {
    set text(font: (s.font, "Noto Sans", "Noto Sans Devanagari"), size: s.size * 1pt, fill: rgb(s.fill),
      weight: if s.bold { "bold" } else { "regular" })
    set align(align-of(s.align))
    set par(leading: 0.65em * s.leading)
    block-of(item)
  }
  let b = block(
    width: item.wMm * 1mm, height: height, inset: s.padMm * 1mm, radius: s.radiusMm * 1mm, breakable: false,
    fill: if s.background != none { rgb(s.background) },
    stroke: if shape { stroke-of(item.data.stroke) } else { stroke-of(s.stroke) },
    clip: item.kind == "image", body,
  )
  if item.rotation != 0 { rotate(item.rotation * 1deg, reflow: false, b) } else { b }
}

// Fixed boxes keep their reserved size; content that needs more grows the box (the band below).
#let reserved(item) = if item.kind in ("text", "image", "line", "rectangle", "divider", "logoEnglish", "logoMarathi", "headerBand", "signature") { item.hMm * 1mm } else { auto }
#let at-page(item) = place(top + left, dx: item.xMm * 1mm, dy: item.yMm * 1mm, styled(item, height: item.hMm * 1mm))

#set page(
  paper: "a4",
  margin: (top: m.top * 1mm, right: m.right * 1mm, bottom: m.bottom * 1mm, left: m.left * 1mm),
  background: context {
    let first = counter(page).get().first() == 1
    for item in if first { plan.firstFixed } else { plan.laterFixed } { at-page(item) }
    if d.cancelled != none {
      place(center + horizon, rotate(-35deg, text(size: 72pt, weight: "bold", fill: rgb(200, 30, 30, 45), d.cancelled)))
    } else if d.at("watermark", default: none) != none {
      place(center + horizon, rotate(-35deg, text(size: 72pt, weight: "bold", fill: rgb(30, 60, 200, 40), d.watermark)))
    }
  },
  footer: context {
    set text(size: 7pt, fill: muted)
    grid(columns: (1fr, auto), d.footer, counter(page).display("1 / 1", both: true))
  },
)

#for (n, b) in plan.bands.enumerate() {
  v(b.gapMm * 1mm, weak: false)
  if b.breaker == none {
    context {
      let hs = b.items.map(i => i.dyMm * 1mm + measure(styled(i, height: reserved(i))).height)
      let h = calc.max(b.heightMm * 1mm, ..hs)
      block(width: 100%, height: h, breakable: false, spacing: 0pt, {
        for i in b.items { place(top + left, dx: i.dxMm * 1mm, dy: i.dyMm * 1mm, styled(i, height: reserved(i))) }
      })
    }
  } else {
    let main = b.items.at(b.breaker)
    block(width: 100%, breakable: true, spacing: 0pt, {
      for (j, i) in b.items.enumerate() {
        if j != b.breaker { place(top + left, dx: i.dxMm * 1mm, dy: i.dyMm * 1mm, styled(i, height: reserved(i))) }
      }
      v(main.dyMm * 1mm, weak: false)
      let body = pad(left: main.dxMm * 1mm, block(width: main.wMm * 1mm, breakable: true, {
        set text(size: main.style.size * 1pt, fill: rgb(main.style.fill))
        block-of(main)
      }))
      body
      // Never shorter than reserved. Content shorter than the reservation never breaks, so its
      // unbroken height is the height it takes on the page.
      context {
        let used = main.dyMm * 1mm + measure(body).height
        let others = b.items.enumerate().filter(((j, i)) => j != b.breaker)
          .map(((j, i)) => i.dyMm * 1mm + measure(styled(i, height: reserved(i))).height)
        let need = calc.max(b.heightMm * 1mm, ..others)
        if used < need { v(need - used, weak: false) }
      }
    })
  }
}

#if plan.bottom != none {
  v(1fr)
  let bp = plan.bottom
  context {
    let hs = bp.items.map(i => i.dyMm * 1mm + measure(styled(i, height: reserved(i))).height)
    block(width: 100%, height: calc.max(bp.heightMm * 1mm, ..hs), breakable: false, {
      for i in bp.items { place(top + left, dx: i.dxMm * 1mm, dy: i.dyMm * 1mm, styled(i, height: reserved(i))) }
    })
  }
}

#let terms = d.at("terms", default: none)
#if terms != none {
  pagebreak()
  block(sticky: true, below: 4pt, text(size: 10pt, weight: "bold", terms.title))
  block(breakable: true, width: 100%, terms.text)
}
