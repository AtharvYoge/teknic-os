import { formatMoney, formatPercent, formatQuantity } from "@/core/format";
import { spiralToInput, type DocumentDraftInput, type DocumentLine, type DocumentVersion, type DraftLineInput } from "./model";

/** Rupee text for an editable price field. Same grouping as the screen displays. */
export function paiseToInput(paise: number): string {
  return formatMoney(paise, { symbol: false, paise: "whenNonZero" });
}

/** Signed rupee text for the rounding adjustment. */
export function signedPaiseToInput(paise: number): string {
  if (paise === 0) return "";
  const text = formatMoney(Math.abs(paise), { symbol: false, paise: "always" }).replace(/,/g, "");
  return paise < 0 ? `-${text}` : text;
}

export function lineToInput(line: DocumentLine): DraftLineInput {
  const discount = line.discount;
  return {
    productId: line.productId,
    sourceLineId: line.sourceLineId,
    productName: line.productName,
    description: line.description,
    hsnSac: line.hsnSac,
    unit: line.unit,
    approvedPricePaise: line.approvedPricePaise,
    gstRateBp: line.gstRateBp,
    quantity: formatQuantity(line.quantityMilli).replace(/,/g, ""),
    unitPrice: paiseToInput(line.unitPricePaise),
    discountKind: discount.kind === "percent" ? "PERCENT" : discount.kind === "fixed" ? "FIXED" : "NONE",
    discountValue:
      discount.kind === "percent"
        ? formatPercent(discount.basisPoints).replace(/%$/, "")
        : discount.kind === "fixed"
          ? paiseToInput(discount.paise)
          : "",
  };
}

/** The editable draft form for a stored draft version. */
export function versionToInput(customerId: string | null, version: DocumentVersion): DocumentDraftInput {
  return {
    customerId,
    documentDate: version.documentDate,
    validUntil: version.validUntil ?? "",
    dueDate: version.dueDate ?? "",
    paymentTerms: version.paymentTerms ?? "",
    customerReference: version.customerReference ?? "",
    customerReferenceDate: version.customerReferenceDate ?? "",
    internalReference: version.internalReference ?? "",
    placeOfSupplyStateCode: version.placeOfSupplyStateCode ?? "",
    terms: version.terms ?? "",
    declaration: version.declaration ?? "",
    notes: version.notes ?? "",
    jurisdiction: version.jurisdiction ?? "",
    issuerAddressKind: version.issuerAddressKind ?? "",
    showBankDetails: version.showBankDetails === null ? "" : version.showBankDetails ? "SHOW" : "HIDE",
    termsPresentation: version.termsPresentation ?? "",
    roundingAdjustment: signedPaiseToInput(version.roundingAdjustmentPaise),
    spiral: spiralToInput(version.spiral),
    lines: version.lines.map(lineToInput),
    advances: version.advances.map((advance) => ({
      receivedOn: advance.receivedOn,
      amount: paiseToInput(advance.amountPaise),
      reference: advance.reference ?? "",
    })),
  };
}
