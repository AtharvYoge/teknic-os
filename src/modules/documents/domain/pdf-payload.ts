import { amountInWords, formatDate, formatMoney, formatPercent, formatQuantity } from "@/core/format";
import { summarizeByHsn } from "@/core/money";
import type { en } from "@/i18n/locales/en";
import type { Language } from "@/i18n/languages";
import { basicOnlyAllowed, type CommercialDocument, type SpiralHighlight } from "./model";
import {
  DEFAULT_PRESENTATION,
  documentLayout,
  issuerAddressKind,
  issuerHeader,
  issuerLogos,
  logoPlacements,
  showsBankDetails,
  signatureCompanyName,
  type DocumentPresentation,
} from "./presentation";
import { TERMS_QR_LABELS, isTermsUrl } from "./terms-qr";

/**
 * What the PDF template prints, as plain strings, built ONLY from a finalized version.
 *
 * Numbers were calculated by the engine at finalization and are read from the stored version.
 * This module formats them and never adds or multiplies money (the HSN summary sums stored line
 * amounts through core/money). It never reads companies, customers or products.
 */

/** Text split into runs; `mark` null is plain. The PDF host validates these before Typst sees them. */
export type PdfRuns = { text: string; mark: "highlight" | "bold" | null }[];

/**
 * Splits `text` at every occurrence of a highlight phrase (longest phrase first, no overlaps).
 * Matching is case-insensitive; the printed text keeps its own case.
 */
export function markRuns(text: string, highlights: readonly SpiralHighlight[]): PdfRuns {
  const phrases = highlights
    .filter((item) => item.text !== "")
    .map((item) => ({ needle: item.text.toLowerCase(), mark: item.style === "BOLD" ? ("bold" as const) : ("highlight" as const) }))
    .sort((a, b) => b.needle.length - a.needle.length);
  const lower = text.toLowerCase();
  const runs: PdfRuns = [];
  let plain = "";
  let i = 0;
  while (i < text.length) {
    const hit = phrases.find((p) => lower.startsWith(p.needle, i));
    if (hit) {
      if (plain !== "") runs.push({ text: plain, mark: null });
      plain = "";
      runs.push({ text: text.slice(i, i + hit.needle.length), mark: hit.mark });
      i += hit.needle.length;
    } else {
      plain += text.charAt(i);
      i += 1;
    }
  }
  if (plain !== "" || runs.length === 0) runs.push({ text: plain, mark: null });
  return runs;
}

export type PdfLabels = (typeof en)["documents"]["pdf"];
export type UnitLabels = (typeof en)["products"]["units"];

export interface PdfRow {
  label: string;
  value: string;
}

export interface PdfPayload {
  language: Language;
  documentId: string;
  finalizedAt: string;
  title: string;
  number: string;
  date: string;
  cancelled: string | null;
  /** Text scale (1 = the original 8.5 pt body) and logo height in mm, from the finalized snapshot. */
  /**
   * Text scale (1 = the original 8.5 pt body), logo height in mm, description text scale and, per
   * printed logo, its placement in the logo area (null: stacked), from the finalized snapshot.
   */
  layout: { fontScale: number; logoHeightMm: number; descriptionScale: number; infoGapMm?: number; logoPlacements: ({ xMm: number; yMm: number; heightMm: number } | null)[] };
  issuer: { name: string; tradeName: string | null; legalName: string | null; tagline: string | null; lines: string[]; hasLogo: boolean };
  billTo: { heading: string; name: string; lines: string[] };
  shipTo: { heading: string; name: string; lines: string[] };
  meta: PdfRow[];
  columns: {
    no: string;
    description: string;
    hsn: string;
    quantity: string;
    unit: string;
    rate: string;
    discount: string;
    taxable: string;
    gst: string;
    amount: string;
  };
  lines: {
    no: string;
    name: string;
    description: string;
    hsn: string;
    quantity: string;
    unit: string;
    rate: string;
    discount: string;
    taxable: string;
    gst: string;
    amount: string;
  }[];
  totals: (PdfRow & { strong: boolean })[];
  amountInWords: PdfRow;
  taxSummary: { title: string; headers: string[]; rows: string[][]; words: PdfRow };
  advances: { title: string; headers: string[]; rows: string[][] } | null;
  sections: { title: string; text: string }[];
  /** Printed on its own page after the signature. Null when the document has no terms or uses the QR. */
  terms: { title: string; text: string } | null;
  /** QR mode: the captured terms link the host encodes (`text`), and the two printed labels. */
  termsQr: { text: string; above: string; below: string } | null;
  /** Null when the document hides bank details or no account was captured. */
  bank: { title: string; rows: PdfRow[] } | null;
  /**
   * Spiral Machinery layout only (absent otherwise): the specification table, the basic cost and
   * the note. `basicOnly` hides the totals and the tax summary (never on a tax invoice).
   */
  spiral?: {
    /** The "Machine" box; null when no machine name was typed. */
    machine: { label: string; value: PdfRuns } | null;
    kindAttn: { label: string; value: PdfRuns } | null;
    intro: string;
    heading: string;
    columns: { no: string; description: string; type: string };
    rows: { no: string; description: PdfRuns; type: PdfRuns }[];
    basicCost: PdfRow;
    note: { label: string; text: PdfRuns } | null;
    basicOnly: boolean;
  };
  signatory: { forCompany: string; name: string | null; designation: string | null; label: string };
  footer: string;
  /**
   * Document Designer (absent without a design, which keeps today's Classic output): the sealed
   * design, the document type it is validated for, and the values its placeholders print.
   */
  design?: unknown;
  documentType?: string;
  placeholders?: Record<string, string>;
}

/** "PROFORMA INVOICE" → "Proforma invoice", for use inside a sentence. Scripts without case are unchanged. */
function sentenceCase(title: string): string {
  return title.charAt(0) + title.slice(1).toLowerCase();
}

interface AddressLike {
  line1: string | null;
  line2: string | null;
  line3: string | null;
  city: string | null;
  state: string;
  stateCode: string | null;
  pincode: string | null;
  country?: string;
}

/** "City - 411001", "City", "411001" or "": a missing part leaves no stray dash. */
export function cityPincode(city: string | null, pincode: string | null): string {
  return [city?.trim(), pincode?.trim()].filter((part): part is string => Boolean(part)).join(" - ");
}

function addressLines(address: AddressLike | null): string[] {
  if (!address) return [];
  const lines = [address.line1, address.line2, address.line3].filter((line): line is string => Boolean(line?.trim()));
  const place = cityPincode(address.city, address.pincode);
  if (place !== "") lines.push(place);
  lines.push(`${address.state}${address.stateCode ? ` (${address.stateCode})` : ""}${address.country && address.country !== "India" ? `, ${address.country}` : ""}`);
  return lines;
}

/**
 * The issuer address as one logical line: each stored line (and any line break typed inside one)
 * is a fragment, joined with commas. Customer addresses keep `addressLines`.
 */
export function joinedAddress(address: AddressLike | null): string {
  return addressLines(address)
    .flatMap((line) => line.split(/\r?\n/))
    .map((fragment) => fragment.trim().replace(/^[,\s]+|[,\s]+$/g, "").replace(/\s*,[\s,]*/g, ", "))
    .filter((fragment) => fragment !== "")
    .join(", ");
}

function money(paise: number): string {
  return formatMoney(paise);
}

export function buildPdfPayload(
  document: CommercialDocument,
  language: Language,
  labels: PdfLabels,
  units: UnitLabels,
  stateName: (code: string) => string,
  presentation: DocumentPresentation = DEFAULT_PRESENTATION,
): PdfPayload {
  const version = document.version;
  const issuer = version.issuerSnapshot;
  const buyer = version.customerSnapshot;
  const totals = version.totals;
  if (
    !version.isFinal ||
    document.displayNumber === null ||
    document.trashedAt !== null ||
    issuer === null ||
    buyer === null ||
    totals === null ||
    version.finalizedAt === null ||
    version.taxType === null ||
    version.placeOfSupplyStateCode === null
  ) {
    throw new RangeError("A PDF is rendered only from a finalized document version.");
  }
  const intra = version.taxType === "INTRA";
  const date = (value: string) => formatDate(value, language, "document");
  const unitLabel = (unit: string | null) =>
    unit === null ? "" : (Object.entries(units).find(([code]) => code === unit)?.[1] ?? unit);

  const header = issuerHeader(issuer, document.type, presentation);
  const addressKind = issuerAddressKind(issuer);
  const selected = addressKind === "PLANT" ? issuer.plantAddress : addressKind === "REGISTERED" ? issuer.registeredAddress : null;
  const addressBlock =
    addressKind === null
      ? [
          joinedAddress(issuer.registeredAddress),
          ...(issuer.plantAddress ? [`${labels.plant}: ${joinedAddress(issuer.plantAddress)}`] : []),
        ].filter((line) => line !== "")
      : selected
        ? [`${labels.addressKinds[addressKind]}: ${joinedAddress(selected)}`]
        : [];
  const phones = [issuer.phone, issuer.phone2 ?? null]
    .map((value) => value?.trim() ?? "")
    .filter((value, index, all) => value !== "" && all.indexOf(value) === index);
  const contactLine = [
    phones.length > 0 ? `${labels.phone}: ${phones.join(", ")}` : null,
    issuer.email ? `${labels.email}: ${issuer.email}` : null,
  ]
    .filter((part): part is string => part !== null)
    .join("  ·  ");
  const issuerLines = [
    ...addressBlock,
    ...(contactLine ? [contactLine] : []),
    ...(issuer.gstin ? [`${labels.gstin}: ${issuer.gstin}`] : []),
    ...(issuer.pan ? [`${labels.pan}: ${issuer.pan}`] : []),
    ...(issuer.udyamNumber ? [`${labels.udyam}: ${issuer.udyamNumber}`] : []),
  ];

  const buyerLines = [
    ...addressLines(buyer.billingAddress),
    ...(buyer.gstin ? [`${labels.gstin}: ${buyer.gstin}`] : []),
    ...(buyer.foreign?.taxNumber ? [`${buyer.foreign.taxLabel ?? labels.foreignTaxId}: ${buyer.foreign.taxNumber}`] : []),
    ...(buyer.foreign?.destination ? [`${labels.exportDestination}: ${buyer.foreign.destination}`] : []),
    ...(buyer.foreign?.currencyNote ? [`${labels.exportCurrency}: ${buyer.foreign.currencyNote}`] : []),
    ...(buyer.contactName ? [`${labels.contact}: ${buyer.contactName}`] : []),
    ...[buyer.phone ? `${labels.phone}: ${buyer.phone}` : null, buyer.email ? `${labels.email}: ${buyer.email}` : null].filter(
      (line): line is string => line !== null,
    ),
  ];
  const shipping = buyer.shippingSameAsBilling ? buyer.billingAddress : buyer.shippingAddress;

  const meta: PdfRow[] = [
    { label: labels.number, value: document.displayNumber },
    { label: labels.date, value: date(version.documentDate) },
    ...(version.validUntil ? [{ label: labels.validUntil, value: date(version.validUntil) }] : []),
    ...(version.dueDate ? [{ label: labels.dueDate, value: date(version.dueDate) }] : []),
    ...(version.customerReference
      ? [
          {
            label: labels.customerReference,
            value: version.customerReferenceDate
              ? `${version.customerReference} (${date(version.customerReferenceDate)})`
              : version.customerReference,
          },
        ]
      : []),
    ...(version.internalReference ? [{ label: labels.internalReference, value: version.internalReference }] : []),
    { label: labels.placeOfSupply, value: `${stateName(version.placeOfSupplyStateCode)} (${version.placeOfSupplyStateCode})` },
    ...(version.paymentTerms ? [{ label: labels.paymentTerms, value: version.paymentTerms }] : []),
  ];

  const lines = version.lines.map((line) => {
    const amounts = line.amounts;
    if (!amounts) throw new RangeError("A finalized line has no stored amounts.");
    const discount =
      line.discount.kind === "percent"
        ? `${formatPercent(line.discount.basisPoints)} (${money(amounts.discountPaise)})`
        : line.discount.kind === "fixed"
          ? money(amounts.discountPaise)
          : "";
    return {
      no: String(line.lineNo),
      name: line.productName,
      description: line.description ?? "",
      hsn: line.hsnSac ?? "",
      quantity: formatQuantity(line.quantityMilli),
      unit: unitLabel(line.unit),
      rate: money(line.unitPricePaise),
      discount,
      taxable: money(amounts.taxablePaise),
      gst: formatPercent(line.gstRateBp),
      amount: money(amounts.lineTotalPaise),
    };
  });

  const rows: (PdfRow & { strong: boolean })[] = [{ label: labels.subtotal, value: money(totals.subtotalPaise), strong: false }];
  if (totals.discountPaise > 0) rows.push({ label: labels.discount, value: `- ${money(totals.discountPaise)}`, strong: false });
  rows.push({ label: labels.taxable, value: money(totals.taxablePaise), strong: false });
  if (intra) {
    rows.push({ label: labels.cgst, value: money(totals.cgstPaise), strong: false });
    rows.push({ label: labels.sgst, value: money(totals.sgstPaise), strong: false });
  } else {
    rows.push({ label: labels.igst, value: money(totals.igstPaise), strong: false });
  }
  if (totals.roundingAdjustmentPaise !== 0) {
    rows.push({ label: labels.roundOff, value: money(totals.roundingAdjustmentPaise), strong: false });
  }
  rows.push({ label: labels.grandTotal, value: money(totals.grandTotalPaise), strong: true });
  if (totals.totalAdvancePaise > 0) {
    rows.push({ label: labels.totalAdvance, value: money(totals.totalAdvancePaise), strong: false });
    rows.push({ label: labels.balanceDue, value: money(totals.balanceDuePaise), strong: true });
  }

  const summary = summarizeByHsn(
    version.lines.map((line) => {
      const amounts = line.amounts;
      if (!amounts) throw new RangeError("A finalized line has no stored amounts.");
      return {
        hsnSac: line.hsnSac,
        gstRateBp: line.gstRateBp,
        taxablePaise: amounts.taxablePaise,
        cgstPaise: amounts.cgstPaise,
        sgstPaise: amounts.sgstPaise,
        igstPaise: amounts.igstPaise,
        taxPaise: amounts.taxPaise,
      };
    }),
  );
  const taxHeaders = intra
    ? [labels.hsn, labels.taxable, labels.rate, labels.cgst, labels.sgst, labels.totalTax]
    : [labels.hsn, labels.taxable, labels.rate, labels.igst, labels.totalTax];
  const taxRows = summary.map((row) =>
    intra
      ? [row.hsnSac ?? "", money(row.taxablePaise), formatPercent(row.gstRateBp), money(row.cgstPaise), money(row.sgstPaise), money(row.taxPaise)]
      : [row.hsnSac ?? "", money(row.taxablePaise), formatPercent(row.gstRateBp), money(row.igstPaise), money(row.taxPaise)],
  );

  // A QR is drawn only for a captured https link that matches the snapshot. Anything else, such as
  // the text QR stored by the first release, prints the version's own terms on the full page.
  const hasTerms = Boolean(version.terms?.trim());
  const link = version.termsQr;
  const qrLink = issuer.termsPresentation === "QR" && hasTerms && link !== null && isTermsUrl(link) ? link : null;
  if (qrLink !== null && issuer.termsUrl !== qrLink) {
    throw new RangeError("The QR link of a finalized document does not match its snapshot.");
  }
  const termsQr: PdfPayload["termsQr"] = qrLink === null ? null : { text: qrLink, ...TERMS_QR_LABELS };
  const terms = hasTerms && qrLink === null ? { title: labels.terms, text: version.terms ?? "" } : null;
  const sections = [
    { title: labels.declaration, text: version.declaration },
    { title: labels.notes, text: version.notes },
    { title: labels.jurisdiction, text: version.jurisdiction },
  ].filter((section): section is { title: string; text: string } => section.text !== null && section.text !== "");

  const bank = showsBankDetails(issuer) ? issuer.bankAccount : null;
  const spiralLabels = labels.spiral;
  // Slicer mirrors Spiral; only the heading and the machine's name differ.
  const slicer = version.spiral?.machine === "SLICER";
  const highlights = version.spiral?.highlights ?? [];
  const marked = (text: string): PdfRuns => markRuns(text, highlights);
  const spiral: PdfPayload["spiral"] = version.spiral
    ? {
        machine: version.spiral.machineName ? { label: spiralLabels.machine, value: marked(version.spiral.machineName) } : null,
        kindAttn: version.spiral.kindAttn ? { label: spiralLabels.kindAttn, value: marked(version.spiral.kindAttn) } : null,
        intro: (version.spiral.discussionDate ? spiralLabels.intro : spiralLabels.introNoDate)
          .replace("{{title}}", sentenceCase(labels.titles[document.type]))
          .replace("{{date}}", version.spiral.discussionDate ? date(version.spiral.discussionDate) : ""),
        heading: slicer ? spiralLabels.slicerHeading : spiralLabels.heading,
        columns: { no: spiralLabels.no, description: spiralLabels.description, type: spiralLabels.type },
        rows: version.spiral.rows.map((row, index) => ({ no: `${String(index + 1)}.`, description: marked(row.description), type: marked(row.type) })),
        // The stored subtotal of the priced machine line(s); nothing is calculated here.
        basicCost: { label: slicer ? spiralLabels.slicerBasicCost : spiralLabels.basicCost, value: money(totals.subtotalPaise) },
        note: version.spiral.note ? { label: spiralLabels.note, text: marked(version.spiral.note) } : null,
        basicOnly: version.spiral.basicOnly && basicOnlyAllowed(document.type),
      }
    : undefined;
  return {
    ...(spiral ? { spiral } : {}),
    language,
    documentId: document.id,
    finalizedAt: version.finalizedAt,
    title: labels.titles[document.type],
    number: document.displayNumber,
    date: date(version.documentDate),
    cancelled: document.status === "CANCELLED" ? labels.cancelled : null,
    layout: { ...documentLayout(issuer), logoPlacements: logoPlacements(issuer, language, presentation) },
    issuer: {
      name: header.name,
      tradeName: header.tradeName,
      legalName: header.legalName,
      tagline: issuer.tagline,
      lines: issuerLines,
      hasLogo: issuerLogos(issuer, language, presentation).length > 0,
    },
    billTo: { heading: labels.billTo, name: buyer.name, lines: buyerLines },
    shipTo: { heading: labels.shipTo, name: buyer.name, lines: addressLines(shipping) },
    meta,
    columns: {
      no: labels.no,
      description: labels.description,
      hsn: labels.hsn,
      quantity: labels.quantity,
      unit: labels.unit,
      rate: labels.rate,
      discount: labels.discount,
      taxable: labels.taxable,
      gst: labels.gst,
      amount: labels.amount,
    },
    lines,
    totals: rows,
    amountInWords: { label: labels.amountInWords, value: amountInWords(totals.grandTotalPaise, language) },
    taxSummary: {
      title: labels.taxSummary,
      headers: taxHeaders,
      rows: taxRows,
      words: { label: labels.taxInWords, value: amountInWords(totals.totalTaxPaise, language) },
    },
    advances:
      version.advances.length === 0
        ? null
        : {
            title: labels.advances,
            headers: [labels.date, labels.reference, labels.amount],
            rows: version.advances.map((advance) => [date(advance.receivedOn), advance.reference ?? "", money(advance.amountPaise)]),
          },
    sections,
    terms,
    termsQr,
    bank: bank
      ? {
          title: labels.bank,
          rows: [
            { label: labels.bankName, value: bank.branch ? `${bank.bankName}, ${bank.branch}` : bank.bankName },
            { label: labels.accountName, value: bank.accountName },
            { label: labels.accountNumber, value: bank.accountNumber },
            { label: labels.ifsc, value: bank.ifsc },
          ],
        }
      : null,
    signatory: {
      forCompany: labels.forCompany.replace("{{name}}", signatureCompanyName(issuer, header)),
      name: issuer.signatoryName?.trim() ? issuer.signatoryName.trim() : null,
      designation: issuer.signatoryDesignation,
      label: labels.signatory,
    },
    footer: labels.footer,
  };
}
