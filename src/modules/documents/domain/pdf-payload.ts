import { amountInWords, formatDate, formatMoney, formatPercent, formatQuantity } from "@/core/format";
import { summarizeByHsn } from "@/core/money";
import type { en } from "@/i18n/locales/en";
import type { Language } from "@/i18n/languages";
import type { CommercialDocument } from "./model";
import { DEFAULT_PRESENTATION, issuerAddressKind, issuerHeader, issuerLogo, type DocumentPresentation } from "./presentation";

/**
 * What the PDF template prints, as plain strings, built ONLY from a finalized version.
 *
 * Numbers were calculated by the engine at finalization and are read from the stored version.
 * This module formats them and never adds or multiplies money (the HSN summary sums stored line
 * amounts through core/money). It never reads companies, customers or products.
 */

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
  bank: { title: string; rows: PdfRow[] } | null;
  signatory: { forCompany: string; name: string | null; designation: string | null; label: string };
  footer: string;
}

interface AddressLike {
  line1: string;
  line2: string | null;
  line3: string | null;
  city: string;
  state: string;
  stateCode: string;
  pincode: string;
  country?: string;
}

function addressLines(address: AddressLike | null): string[] {
  if (!address) return [];
  const lines = [address.line1, address.line2, address.line3].filter((line): line is string => Boolean(line));
  lines.push(`${address.city} - ${address.pincode}`);
  lines.push(`${address.state} (${address.stateCode})${address.country && address.country !== "India" ? `, ${address.country}` : ""}`);
  return lines;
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
          ...addressLines(issuer.registeredAddress),
          ...(issuer.plantAddress ? [`${labels.plant}: ${addressLines(issuer.plantAddress).join(", ")}`] : []),
        ]
      : selected
        ? [`${labels.addressKinds[addressKind]}: ${addressLines(selected)[0] ?? ""}`, ...addressLines(selected).slice(1)]
        : [];
  const issuerLines = [
    ...addressBlock,
    ...(issuer.gstin ? [`${labels.gstin}: ${issuer.gstin}`] : []),
    ...(issuer.pan ? [`${labels.pan}: ${issuer.pan}`] : []),
    ...(issuer.udyamNumber ? [`${labels.udyam}: ${issuer.udyamNumber}`] : []),
    ...[issuer.phone ? `${labels.phone}: ${issuer.phone}` : null, issuer.email ? `${labels.email}: ${issuer.email}` : null].filter(
      (line): line is string => line !== null,
    ),
  ];

  const buyerLines = [
    ...addressLines(buyer.billingAddress),
    ...(buyer.gstin ? [`${labels.gstin}: ${buyer.gstin}`] : []),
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

  const sections = [
    { title: labels.terms, text: version.terms },
    { title: labels.declaration, text: version.declaration },
    { title: labels.notes, text: version.notes },
    { title: labels.jurisdiction, text: version.jurisdiction },
  ].filter((section): section is { title: string; text: string } => section.text !== null && section.text !== "");

  const bank = issuer.bankAccount;
  return {
    language,
    documentId: document.id,
    finalizedAt: version.finalizedAt,
    title: labels.titles[document.type],
    number: document.displayNumber,
    date: date(version.documentDate),
    cancelled: document.status === "CANCELLED" ? labels.cancelled : null,
    issuer: {
      name: header.name,
      tradeName: header.tradeName,
      legalName: header.legalName,
      tagline: issuer.tagline,
      lines: issuerLines,
      hasLogo: issuerLogo(issuer, language, presentation) !== null,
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
      forCompany: labels.forCompany.replace("{{name}}", header.legalName ?? header.name),
      name: issuer.signatoryName,
      designation: issuer.signatoryDesignation,
      label: labels.signatory,
    },
    footer: labels.footer,
  };
}
