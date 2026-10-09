// TEKNIC OS commercial document: one layout for Quotation, Proforma Invoice and Tax Invoice.
// Every value is a preformatted string from the finalized document version (data.json).
// This template lays text out. It does not calculate, look anything up, or read system fonts.

#let d = json("/data.json")
#let muted = luma(90)
#let rule = 0.5pt + luma(165)

#set document(title: d.title + " " + d.number, author: d.issuer.name)
#set page(
  paper: "a4",
  margin: (x: 13mm, top: 12mm, bottom: 15mm),
  background: if d.cancelled != none {
    place(center + horizon, rotate(-35deg, text(size: 72pt, weight: "bold", fill: rgb(200, 30, 30, 45), d.cancelled)))
  },
  footer: context {
    set text(size: 7pt, fill: muted)
    grid(columns: (1fr, auto), d.footer, counter(page).display("1 / 1", both: true))
  },
)
#set text(font: ("Noto Sans", "Noto Sans Devanagari"), size: 8.5pt, lang: d.language, fallback: false)
#set par(leading: 0.5em, spacing: 0.7em)
#set table(stroke: rule, inset: (x: 4pt, y: 3.5pt))

#let lines(items) = if items.len() > 0 { items.join(linebreak()) }
#let label(body) = text(size: 7.5pt, fill: muted, body)

#grid(
  columns: (auto, 1fr, auto),
  column-gutter: 10pt,
  align: (left + top, left + top, right + top),
  if d.logoPath != none { image(d.logoPath, height: 18mm) },
  [
    #text(size: 14pt, weight: "bold", d.issuer.name)
    #if d.issuer.tradeName != none [ \ #d.issuer.tradeName]
    #if d.issuer.at("legalName", default: none) != none [ \ #text(size: 7.5pt, fill: muted, d.issuer.legalName)]
    #if d.issuer.tagline != none [ \ #text(fill: muted, d.issuer.tagline)]
    #v(2pt)
    #text(size: 7.5pt, lines(d.issuer.lines))
  ],
  [
    #text(size: 13pt, weight: "bold", d.title) \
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
      [#text(weight: "bold", l.name)#if l.description != "" [ \ #text(size: 7.5pt, fill: muted, l.description)]],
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

#align(right, table(
  columns: (auto, auto),
  stroke: none,
  align: (left, right),
  inset: (x: 4pt, y: 2pt),
  ..d.totals
    .map(r => if r.strong { (text(weight: "bold", r.label), text(weight: "bold", r.value)) } else { (r.label, r.value) })
    .flatten(),
))

#block[#label(d.amountInWords.label) \ #text(weight: "bold", d.amountInWords.value)]
#v(4pt)

#block(breakable: false)[
  #text(weight: "bold", d.taxSummary.title)
  #table(
    columns: range(d.taxSummary.headers.len()).map(_ => 1fr),
    align: (x, y) => if x == 0 { left } else { right },
    table.header(..d.taxSummary.headers.map(h => text(weight: "bold", h))),
    ..d.taxSummary.rows.flatten(),
  )
  #label(d.taxSummary.words.label) \
  #d.taxSummary.words.value
]

#if d.advances != none [
  #text(weight: "bold", d.advances.title)
  #table(
    columns: (auto, 1fr, auto),
    align: (x, y) => if x == 2 { right } else { left },
    table.header(..d.advances.headers.map(h => text(weight: "bold", h))),
    ..d.advances.rows.flatten(),
  )
]

#for s in d.sections [
  #block(breakable: true)[#text(weight: "bold", s.title) \ #s.text]
]

#v(6pt)
#grid(
  columns: (1fr, auto),
  column-gutter: 16pt,
  if d.bank != none [
    #text(weight: "bold", d.bank.title)
    #table(
      columns: (auto, 1fr),
      stroke: none,
      inset: (x: 0pt, y: 1.5pt),
      column-gutter: 6pt,
      ..d.bank.rows.map(r => (label(r.label), r.value)).flatten(),
    )
  ],
  align(right)[
    #text(weight: "bold", d.signatory.forCompany)
    #v(16mm)
    #if d.signatory.name != none [#d.signatory.name \ ]
    #if d.signatory.designation != none [#d.signatory.designation \ ]
    #label(d.signatory.label)
  ],
)

// Terms always start on their own page after the signature, and only when there are terms.
// The heading sticks to the first lines; long text flows onto further pages.
#let terms = d.at("terms", default: none)
#if terms != none {
  pagebreak()
  block(sticky: true, below: 4pt, text(size: 10pt, weight: "bold", terms.title))
  block(breakable: true, width: 100%, terms.text)
}
