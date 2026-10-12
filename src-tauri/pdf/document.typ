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
// Logos never take more than this much of the header width, together.
#let logo-box-width = 70mm
#let logo-gap = 3mm

#set document(title: d.title + " " + d.number, author: d.issuer.name)
#set page(
  paper: "a4",
  margin: (x: 13mm, top: 12mm, bottom: 15mm),
  background: if d.cancelled != none {
    place(center + horizon, rotate(-35deg, text(size: 72pt, weight: "bold", fill: rgb(200, 30, 30, 45), d.cancelled)))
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

// Each logo keeps its aspect ratio: drawn at the configured height, or narrower when it is wide.
#let logo-paths = d.at("logoPaths", default: ())
#let logo-cell = if logo-paths.len() > 0 {
  let each = (logo-box-width - logo-gap * (logo-paths.len() - 1)) / logo-paths.len()
  stack(dir: ltr, spacing: logo-gap, ..logo-paths.map(path => context {
    let natural = measure(image(path, height: logo-height))
    if natural.width > each { image(path, width: each) } else { image(path, height: logo-height) }
  }))
}

#grid(
  columns: (auto, 1fr, auto),
  column-gutter: 10pt,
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

#v(4pt)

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
      [#text(weight: "bold", l.name)#if l.description != "" [ \ #text(size: fs(7.5), fill: muted, l.description)]],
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
