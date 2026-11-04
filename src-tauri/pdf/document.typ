// TEKNIC OS commercial document: one layout for Quotation, Proforma Invoice and Tax Invoice.
// Every value is a preformatted string from the finalized document version (data.json).
// This template lays text out. It does not calculate, look anything up, or read system fonts.

#let d = json("/data.json")
#let muted = luma(90)
#let rule = 0.5pt + luma(165)

// Appearance captured with the document. Older payloads have none: the original sizes apply.
#let layout = d.at("layout", default: (:))
#let text-scale = layout.at("fontScale", default: 1.0)
#let fs(size) = size * text-scale * 1pt
#let logo-height = layout.at("logoHeightMm", default: 18) * 1mm
// Only the item description text under each item name; names and everything else are unchanged.
#let description-scale = layout.at("descriptionScale", default: 1.0)
// No logo is wider than this. The English logo comes first; the Marathi logo sits directly below it.
#let logo-box-width = 70mm
#let logo-gap = 3mm

#set document(title: d.title + " " + d.number, author: d.issuer.name)
#set page(
  paper: "a4",
  margin: (x: 13mm, top: 12mm, bottom: 15mm),
  background: if d.cancelled != none {
    place(center + horizon, rotate(-35deg, text(size: 72pt, weight: "bold", fill: rgb(200, 30, 30, 45), d.cancelled)))
  } else if d.at("watermark", default: none) != none {
    // Draft preview only: never present on an issued document.
    place(center + horizon, rotate(-35deg, text(size: 72pt, weight: "bold", fill: rgb(30, 60, 200, 40), d.watermark)))
  },
  footer: context {
    set text(size: fs(7), fill: muted)
    grid(columns: (1fr, auto), d.footer, counter(page).display("1 / 1", both: true))
  },
)
#set text(font: ("Noto Sans", "Noto Sans Devanagari"), size: fs(8.5), lang: d.language, fallback: false)
#set par(leading: 0.5em, spacing: 0.7em)
#set table(stroke: rule, inset: (x: 4pt, y: 3.5pt))

#let lines(items) = if items.len() > 0 { items.join(linebreak()) }
#let label(body) = text(size: fs(7.5), fill: muted, body)

// Each logo keeps its aspect ratio: drawn at its height, or narrower when it is wide.
// Without placements the logos stack (English first, Marathi directly below). With a placement
// (from the company's header layout), each logo goes to its x/y in a fixed logo area, clamped so it
// never leaves the area; the text column starts to the right of the area, so they never overlap.
#let logo-paths = d.at("logoPaths", default: ())
#let logo-places = layout.at("logoPlacements", default: ())
#let logo-area-height = 40mm
#let placed = logo-places.any(p => p != none)
#let fit(path, height, max-width) = context {
  let natural = measure(image(path, height: height))
  if natural.width > max-width { image(path, width: max-width) } else { image(path, height: height) }
}
#let logo-cell = if logo-paths.len() == 0 { none } else if not placed {
  stack(dir: ttb, spacing: logo-gap, ..logo-paths.map(path => fit(path, logo-height, logo-box-width)))
} else {
  let spots = logo-paths.enumerate().map(((i, path)) => {
    let p = logo-places.at(i, default: none)
    let h = if p == none { logo-height } else { p.heightMm * 1mm }
    let y = if p == none { i * (logo-height + logo-gap) } else { p.yMm * 1mm }
    let x = if p == none { 0mm } else { p.xMm * 1mm }
    (path: path, x: x, y: calc.min(y, logo-area-height - h), h: h)
  })
  let bottom = calc.max(..spots.map(s => s.y + s.h))
  // The area is only as wide as the logos need, so the company information starts right after them.
  context {
    let drawn = spots.map(s => {
      let natural = measure(image(s.path, height: s.h))
      let w = calc.min(natural.width, logo-box-width)
      (..s, w: w, x: calc.max(0mm, calc.min(s.x, logo-box-width - w)), wide: natural.width > logo-box-width)
    })
    let right = calc.max(..drawn.map(s => s.x + s.w))
    box(width: right, height: calc.min(bottom, logo-area-height), {
      for s in drawn {
        place(top + left, dx: s.x, dy: s.y, if s.wide { image(s.path, width: s.w) } else { image(s.path, height: s.h) })
      }
    })
  }
}

// Gap between the logos and the company information. Documents captured before the setting keep 10pt.
#let info-gap = if "infoGapMm" in layout { layout.infoGapMm * 1mm } else { 10pt }

#grid(
  columns: (auto, 1fr, auto),
  column-gutter: (info-gap, 10pt),
  align: (left + top, left + top, right + top),
  logo-cell,
  [
    #text(size: fs(14), weight: "bold", d.issuer.name)
    #if d.issuer.tradeName != none [ \ #d.issuer.tradeName]
    #if d.issuer.at("legalName", default: none) != none [ \ #text(size: fs(7.5), fill: muted, d.issuer.legalName)]
    #if d.issuer.tagline != none [ \ #text(fill: muted, d.issuer.tagline)]
    #v(2pt)
    #text(size: fs(7.5), lines(d.issuer.lines))
  ],
  [
    #text(size: fs(13), weight: "bold", d.title) \
    #text(weight: "bold", d.number) \
    #d.date
  ],
)

#line(length: 100%, stroke: 0.8pt)

#let party(p) = [
  #label(upper(p.heading)) \
  #text(weight: "bold", p.name)
  #if p.lines.len() > 0 [ \ #lines(p.lines)]
]

#grid(
  columns: (1fr, 1fr, 1.1fr),
  column-gutter: 10pt,
  party(d.billTo),
  party(d.shipTo),
  table(
    columns: (auto, 1fr),
    stroke: none,
    inset: (x: 0pt, y: 1.5pt),
    column-gutter: 6pt,
    ..d.meta.map(m => (label(m.label), m.value)).flatten(),
  ),
)

// Spiral Machinery layout: a specification table without prices, then the basic cost and the
// note. The machine is one priced line, shown through the totals and the tax summary below.
// Marked text (Spiral/Slicer): a plain string, or runs checked by the host (pdf/marks.rs).
#let runs(v) = if type(v) == str { v } else {
  v.map(r => if r.mark == "highlight" { highlight(fill: rgb("#ffd702"), r.text) }
    else if r.mark == "bold" { text(weight: "bold", r.text) } else { r.text }).join()
}
#let spiral = d.at("spiral", default: none)
// "Show only basic cost" (never on a tax invoice): no totals or tax summary.
#let full = spiral == none or not spiral.basicOnly

#if spiral != none [
  #if spiral.at("machine", default: none) != none [#box(stroke: 0.6pt, inset: (x: 5pt, y: 3pt))[#label(spiral.machine.label) #text(weight: "bold", runs(spiral.machine.value))] \ ]
  #if spiral.kindAttn != none [#label(spiral.kindAttn.label) #text(weight: "bold", runs(spiral.kindAttn.value)) \ ]
  #if spiral.intro != none [#spiral.intro]
  #v(2pt)
  #align(center, text(size: fs(10), weight: "bold", spiral.heading))
  #table(
    columns: (auto, 1fr, 1fr),
    align: left,
    table.header(..(spiral.columns.no, spiral.columns.description, spiral.columns.type).map(h => text(weight: "bold", h))),
    ..spiral.rows.map(r => (r.no, runs(r.description), runs(r.type))).flatten(),
    table.cell(colspan: 3, text(weight: "bold", spiral.basicCost.label + " : " + spiral.basicCost.value)),
    ..if spiral.note != none { (table.cell(colspan: 3, [#text(weight: "bold", spiral.note.label) \ #runs(spiral.note.text)]),) },
  )
]

#if spiral == none [
  #let c = d.columns
  #table(
    columns: (auto, 1fr, auto, auto, auto, auto, auto, auto, auto, auto),
    align: (x, y) => if x >= 3 and x != 4 { right } else { left },
    table.header(
      ..(c.no, c.description, c.hsn, c.quantity, c.unit, c.rate, c.discount, c.taxable, c.gst, c.amount)
        .map(h => text(weight: "bold", h)),
    ),
    ..d.lines
      .map(l => (
        l.no,
        [#text(weight: "bold", l.name)#if l.description != "" [ \ #text(size: fs(7.5 * description-scale), fill: muted, l.description)]],
        l.hsn,
        l.quantity,
        l.unit,
        l.rate,
        l.discount,
        l.taxable,
        l.gst,
        l.amount,
      ))
      .flatten(),
  )
]

#if full [
  // Full width, so the amounts end on the same right edge as the item table's Amount column.
  #block(breakable: false, width: 100%, align(right, table(
    columns: (auto, auto),
    stroke: none,
    align: (left, right),
    inset: (x: 4pt, y: 2pt),
    ..d.totals
      .map(r => if r.strong { (text(weight: "bold", r.label), text(weight: "bold", r.value)) } else { (r.label, r.value) })
      .flatten(),
  )))

  #block(breakable: false)[#label(d.amountInWords.label) \ #text(weight: "bold", d.amountInWords.value)]
  #v(4pt)

  // The heading stays with the table; a long summary continues on the next page with its header.
  #block(sticky: true, below: 3pt, text(weight: "bold", d.taxSummary.title))
  #table(
    columns: range(d.taxSummary.headers.len()).map(_ => 1fr),
    align: (x, y) => if x == 0 { left } else { right },
    table.header(..d.taxSummary.headers.map(h => text(weight: "bold", h))),
    ..d.taxSummary.rows.flatten(),
  )
  #block(breakable: false)[#label(d.taxSummary.words.label) \ #d.taxSummary.words.value]
]

#if d.advances != none [
  #block(sticky: true, below: 3pt, text(weight: "bold", d.advances.title))
  #table(
    columns: (auto, 1fr, auto),
    align: (x, y) => if x == 2 { right } else { left },
    table.header(..d.advances.headers.map(h => text(weight: "bold", h))),
    ..d.advances.rows.flatten(),
  )
]

// Bank details close the financial part, before the notes and the signature. Never split: when the
// block does not fit, all of it moves to the next page. Absent when hidden or not configured.
#if d.bank != none {
  v(4pt)
  block(breakable: false, width: 100%)[
    #text(weight: "bold", d.bank.title)
    #table(
      columns: (auto, 1fr),
      stroke: none,
      inset: (x: 0pt, y: 1.5pt),
      column-gutter: 6pt,
      ..d.bank.rows.map(r => (label(r.label), r.value)).flatten(),
    )
  ]
}

#for s in d.sections {
  block(sticky: true, below: 2pt, text(weight: "bold", s.title))
  block(breakable: true, width: 100%, s.text)
}

#v(6pt)
#block(breakable: false, width: 100%, align(right)[
  #text(weight: "bold", d.signatory.forCompany)
  #v(16mm)
  #if d.signatory.name != none [#d.signatory.name \ ]
  #if d.signatory.designation != none [#d.signatory.designation \ ]
  #label(d.signatory.label)
])

// QR mode: the document's sealed terms in a QR at the bottom right of the last page, below
// everything else. Never split; when it does not fit under the signature it starts the next page.
#let qr = d.at("termsQr", default: none)
#if qr != none {
  v(1fr)
  align(right, block(breakable: false, stack(
    dir: ttb,
    spacing: 2pt,
    align(center, text(size: fs(7.5), weight: "bold", qr.above)),
    // The stroke is drawn inside the box, so the border never crosses the page margin.
    box(stroke: 0.8pt + black, fill: white, inset: 0.8pt, outset: -0.4pt, image(d.termsQrPath, width: d.termsQrSizeMm * 1mm)),
    align(center, text(size: fs(7.5), qr.below)),
  )))
}

// Page mode: terms start on their own page after the signature, and only when there are terms.
// The heading sticks to the first lines; long text flows onto further pages.
#let terms = d.at("terms", default: none)
#if terms != none {
  pagebreak()
  block(sticky: true, below: 4pt, text(size: fs(10), weight: "bold", terms.title))
  block(breakable: true, width: 100%, terms.text)
}
