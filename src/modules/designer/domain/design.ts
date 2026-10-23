import { z } from "zod";
import classicJson from "../../../../src-tauri/design/fixtures/valid/classic.json";
import placeholderJson from "../../../../src-tauri/design/placeholders.json";

/**
 * Mirror of the Rust design model (src-tauri/src/design/model.rs) and of its reject rules
 * (validate.rs). The Rust host is the authority: it validates again, clamps out-of-range numbers
 * and falls back to Classic. This mirror lets the editor say up front whether a design will be
 * refused; both sides run the shared fixtures in src-tauri/design/fixtures.
 */

export const SCHEMA_VERSION = 1;
export const PAGE_WIDTH_MM = 210;
export const PAGE_HEIGHT_MM = 297;
export const MAX_DESIGN_BYTES = 1024 * 1024;
export const MAX_ELEMENTS = 200;
export const MAX_PARAGRAPHS = 200;
export const MAX_RUNS = 200;
export const MAX_TEXT_CHARS = 10_000;
export const MIN_REQUIRED_FONT_PT = 6;
export const MIN_REQUIRED_CONTRAST = 3;

export const PLACEHOLDERS: readonly string[] = z.array(z.string()).parse(placeholderJson);

export type DesignDocumentType = "QUOTATION" | "PROFORMA_INVOICE" | "TAX_INVOICE";
export type DesignLayout = "STANDARD" | "SPIRAL";

const BRAND_KEYS = ["primary", "secondary", "accent", "text", "muted"] as const;
const HEX = /^#[0-9A-Fa-f]{6}$/;
const SHA = /^[0-9a-f]{64}$/;

export function isColour(value: string): boolean {
  return HEX.test(value) || brandKey(value) !== null;
}

function brandKey(value: string): (typeof BRAND_KEYS)[number] | null {
  if (!value.startsWith("brand.")) return null;
  const key = value.slice(6);
  return (BRAND_KEYS as readonly string[]).includes(key) ? (key as (typeof BRAND_KEYS)[number]) : null;
}

const fontFamily = z.enum(["Noto Sans", "Noto Sans Devanagari"]);
const align = z.enum(["left", "center", "right", "justify"]);
const borderStyle = z.enum(["solid", "dashed", "dotted"]);
const border = z.strictObject({ widthPt: z.number(), color: z.string(), style: borderStyle });

const marks = z.strictObject({
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  strike: z.boolean().optional(),
  superscript: z.boolean().optional(),
  subscript: z.boolean().optional(),
  color: z.string().optional(),
  highlight: z.string().optional(),
  fontFamily: fontFamily.optional(),
  fontSize: z.number().optional(),
  letterSpacing: z.number().optional(),
});
const run = z.strictObject({ text: z.string().optional(), placeholder: z.string().optional(), marks: marks.optional() });
const u8 = z.number().int().min(0).max(255);
const paragraph = z.strictObject({
  align: align.optional(),
  lineHeight: z.number().optional(),
  spaceBeforePt: z.number().optional(),
  spaceAfterPt: z.number().optional(),
  indent: u8.optional(),
  list: z.enum(["none", "bullet", "numbered"]).optional(),
  level: u8.optional(),
  runs: z.array(run),
});
const richText = z.strictObject({ paragraphs: z.array(paragraph) });
export type RichMarks = z.infer<typeof marks>;
export type RichRun = z.infer<typeof run>;
export type RichParagraph = z.infer<typeof paragraph>;
export type RichText = z.infer<typeof richText>;

const style = z.strictObject({
  fontFamily: fontFamily.optional(),
  fontSize: z.number().optional(),
  fontWeight: z.enum(["regular", "bold"]).optional(),
  color: z.string().optional(),
  align: align.optional(),
  lineHeight: z.number().optional(),
  paddingMm: z.number().optional(),
  border: border.optional(),
  background: z.string().optional(),
  cornerRadiusMm: z.number().optional(),
  opacity: z.number().optional(),
});

export const ELEMENT_TYPES = [
  "logoEnglish", "logoMarathi", "companyInfo", "docMeta", "billTo", "shipTo", "kindAttn", "itemsTable",
  "spiralSpecTable", "totals", "amountInWords", "hsnSummary", "bankDetails", "notes", "termsQr", "signature",
  "text", "image", "line", "rectangle", "divider", "headerBand",
] as const;
export type ElementType = (typeof ELEMENT_TYPES)[number];
const DESIGN_TYPES: readonly ElementType[] = ["text", "image", "line", "rectangle", "divider", "headerBand"];
export const isDesignType = (type: ElementType): boolean => DESIGN_TYPES.includes(type);

const element = z.strictObject({
  id: z.string(),
  type: z.enum(ELEMENT_TYPES),
  name: z.string(),
  xMm: z.number(),
  yMm: z.number(),
  wMm: z.number(),
  hMm: z.number(),
  rotationDeg: z.number().optional(),
  locked: z.boolean().optional(),
  hidden: z.boolean().optional(),
  groupId: z.string().optional(),
  anchor: z.enum(["top", "bottom"]),
  style: style.optional(),
  props: z.unknown().optional(),
});
export type DesignElement = z.infer<typeof element>;

const brandColours = z.strictObject({
  primary: z.string().optional(),
  secondary: z.string().optional(),
  accent: z.string().optional(),
  text: z.string().optional(),
  muted: z.string().optional(),
});
export type Brand = z.infer<typeof brandColours>;

export const designSchema = z.strictObject({
  version: z.number().int().nonnegative(),
  base: z.enum(["classic", "free"]),
  page: z.strictObject({
    size: z.literal("A4"),
    marginsMm: z.strictObject({ top: z.number(), right: z.number(), bottom: z.number(), left: z.number() }),
  }),
  firstPage: z.strictObject({ elements: z.array(element) }),
  continuation: z.strictObject({ repeatHeader: z.boolean(), elements: z.array(element) }),
  brand: brandColours.optional(),
});
export type Design = z.infer<typeof designSchema>;

const textProps = z.strictObject({
  content: richText,
  fit: z
    .union([
      z.strictObject({ mode: z.literal("none") }),
      z.strictObject({ mode: z.literal("shrink"), minSize: z.number(), maxLines: z.number().int().nonnegative() }),
    ])
    .optional(),
});
const imageProps = z.strictObject({ asset: z.string(), fit: z.enum(["fit", "fill", "original"]).optional() });
const shapeProps = z.strictObject({ stroke: border.optional() });
const headerBandProps = z.strictObject({ autoHeight: z.boolean().optional() });
const COLUMNS = ["no", "description", "hsn", "quantity", "unit", "rate", "discount", "taxable", "gst", "amount"] as const;
const tableProps = z.strictObject({
  columns: z.array(z.strictObject({ key: z.enum(COLUMNS), width: z.number() })),
  headerFill: z.string().optional(),
  zebra: z.boolean().optional(),
  borderStyle: borderStyle.optional(),
});
const blockProps = z.strictObject({ heading: richText.optional(), caption: richText.optional(), asset: z.string().optional() });

export const CLASSIC_DESIGN: Design = designSchema.parse(classicJson);

/** One reason, same codes as the Rust `Warning`. */
export interface DesignIssue {
  code: string;
  element?: string;
  detail?: string;
}

export type DesignCheck = { ok: true; design: Design; warnings: DesignIssue[] } | { ok: false; errors: DesignIssue[] };

/** Elements a Tax Invoice must print (Rust `TAX_INVOICE_REQUIRED`): movable, never removable. */
export const TAX_INVOICE_REQUIRED: readonly ElementType[] = ["companyInfo", "docMeta", "billTo", "itemsTable", "hsnSummary"];

export function resolveColour(value: string, brand: Brand | undefined): string | null {
  if (HEX.test(value)) return value.toUpperCase();
  const key = brandKey(value);
  const found = key ? brand?.[key] : undefined;
  return found && HEX.test(found) ? found.toUpperCase() : null;
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG contrast ratio of two `#RRGGBB` colours, 1..21. */
export function contrast(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function issuesOf(error: z.ZodError, code: string, id?: string): DesignIssue[] {
  return [{ code, ...(id ? { element: id } : {}), detail: error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }];
}

function richChecks(text: z.infer<typeof richText>, id: string, warnings: DesignIssue[], errors: DesignIssue[]): void {
  if (text.paragraphs.length > MAX_PARAGRAPHS) {
    errors.push({ code: "too_many_paragraphs", element: id });
    return;
  }
  let chars = 0;
  for (const p of text.paragraphs) {
    if (p.runs.length > MAX_RUNS) {
      errors.push({ code: "too_many_runs", element: id });
      return;
    }
    for (const r of p.runs) {
      if (r.text !== undefined && r.placeholder === undefined) chars += Array.from(r.text).length;
      else if (r.text === undefined && r.placeholder !== undefined) {
        if (r.placeholder.length > 64) errors.push({ code: "placeholder", element: id });
        else if (!PLACEHOLDERS.includes(r.placeholder)) warnings.push({ code: "unknown_placeholder", element: id, detail: r.placeholder });
      } else errors.push({ code: "run", element: id, detail: "text xor placeholder" });
      for (const c of [r.marks?.color, r.marks?.highlight]) if (c !== undefined && !isColour(c)) errors.push({ code: "colour", element: id, detail: c });
    }
    if (chars > MAX_TEXT_CHARS) {
      errors.push({ code: "text_too_long", element: id });
      return;
    }
  }
}

function propsChecks(e: DesignElement, warnings: DesignIssue[], errors: DesignIssue[]): void {
  const props = e.props ?? {};
  const colour = (c: string | undefined) => {
    if (c !== undefined && !isColour(c)) errors.push({ code: "colour", element: e.id, detail: c });
  };
  const parse = <T>(schema: z.ZodType<T>): T | null => {
    const result = schema.safeParse(props);
    if (result.success) return result.data;
    errors.push(...issuesOf(result.error, "props", e.id));
    return null;
  };
  switch (e.type) {
    case "text": {
      const p = parse(textProps);
      if (p) richChecks(p.content, e.id, warnings, errors);
      return;
    }
    case "image": {
      const p = parse(imageProps);
      if (p && !SHA.test(p.asset)) errors.push({ code: "asset", element: e.id });
      return;
    }
    case "line":
    case "rectangle":
    case "divider":
      colour(parse(shapeProps)?.stroke?.color);
      return;
    case "headerBand":
      parse(headerBandProps);
      return;
    case "itemsTable": {
      const p = parse(tableProps);
      if (!p) return;
      if (p.columns.length === 0 || p.columns.length > 10) errors.push({ code: "columns", element: e.id });
      if (new Set(p.columns.map((c) => c.key)).size !== p.columns.length) errors.push({ code: "columns", element: e.id, detail: "duplicate" });
      colour(p.headerFill);
      return;
    }
    case "logoEnglish":
    case "logoMarathi":
    case "companyInfo":
    case "docMeta":
    case "billTo":
    case "shipTo":
    case "kindAttn":
    case "spiralSpecTable":
    case "totals":
    case "amountInWords":
    case "hsnSummary":
    case "bankDetails":
    case "notes":
    case "termsQr":
    case "signature": {
      const p = parse(blockProps);
      if (!p) return;
      for (const rich of [p.heading, p.caption]) if (rich) richChecks(rich, e.id, warnings, errors);
      const slot = e.type === "logoEnglish" || e.type === "logoMarathi";
      if (p.asset !== undefined && (!slot || !SHA.test(p.asset))) errors.push({ code: "asset", element: e.id });
    }
  }
}

function textColours(e: DesignElement, brand: Brand | undefined): [string, string, number][] {
  const background = (e.style?.background && resolveColour(e.style.background, brand)) || "#FFFFFF";
  const base = (e.style?.color && resolveColour(e.style.color, brand)) || "#000000";
  const size = e.style?.fontSize ?? 8.5;
  const out: [string, string, number][] = [[base, background, size]];
  const props = blockProps.safeParse(e.props ?? {});
  if (props.success) {
    for (const rich of [props.data.heading, props.data.caption]) {
      for (const r of rich?.paragraphs.flatMap((p) => p.runs) ?? []) {
        const fg = (r.marks?.color && resolveColour(r.marks.color, brand)) || base;
        const bg = (r.marks?.highlight && resolveColour(r.marks.highlight, brand)) || background;
        out.push([fg, bg, r.marks?.fontSize ?? size]);
      }
    }
  }
  return out;
}

function taxInvoiceChecks(design: Design, errors: DesignIssue[]): void {
  const elements = design.firstPage.elements;
  for (const type of TAX_INVOICE_REQUIRED) {
    const found = elements.filter((e) => e.type === type);
    if (found.length === 0) errors.push({ code: "required_missing", detail: type });
    for (const e of found) {
      if (e.hidden) errors.push({ code: "required_hidden", element: e.id });
      if (e.style?.opacity === 0) errors.push({ code: "required_invisible", element: e.id });
      for (const [fg, bg, size] of textColours(e, design.brand)) {
        if (size < MIN_REQUIRED_FONT_PT) errors.push({ code: "required_too_small", element: e.id, detail: String(size) });
        if (contrast(fg, bg) < MIN_REQUIRED_CONTRAST) errors.push({ code: "required_low_contrast", element: e.id, detail: `${fg}/${bg}` });
      }
      if (type === "itemsTable") {
        const t = tableProps.safeParse(e.props ?? {});
        if (!t.success) errors.push({ code: "required_column", element: e.id });
        else for (const key of ["hsn", "gst"] as const) if (!t.data.columns.some((c) => c.key === key)) errors.push({ code: "required_column", element: e.id, detail: key });
      }
    }
  }
}

/** Would the Rust host print this design for `type`? Mirrors `validate::parse` + `validate`. */
export function checkDesign(json: string, type: DesignDocumentType): DesignCheck {
  if (new TextEncoder().encode(json).length > MAX_DESIGN_BYTES) return { ok: false, errors: [{ code: "too_large" }] };
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (error) {
    return { ok: false, errors: [{ code: "malformed", detail: String(error) }] };
  }
  const parsed = designSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: issuesOf(parsed.error, "malformed") };
  const design = parsed.data;
  if (design.version !== SCHEMA_VERSION) return { ok: false, errors: [{ code: "version", detail: String(design.version) }] };
  const errors: DesignIssue[] = [];
  const warnings: DesignIssue[] = [];
  for (const c of Object.values(design.brand ?? {})) if (!HEX.test(c)) errors.push({ code: "colour", detail: c });
  const ids = new Set<string>();
  for (const list of [design.firstPage.elements, design.continuation.elements]) {
    if (list.length > MAX_ELEMENTS) {
      errors.push({ code: "too_many_elements", detail: String(list.length) });
      continue;
    }
    for (const e of list) {
      if (ids.has(e.id)) errors.push({ code: "duplicate_id", element: e.id });
      ids.add(e.id);
      const badId = e.id === "" || Array.from(e.id).length > 64 || Array.from(e.name).length > 120 || (e.groupId !== undefined && (e.groupId === "" || e.groupId.length > 64));
      if (badId) {
        errors.push({ code: "identity", element: e.id });
        continue;
      }
      if (!isDesignType(e.type) && (e.rotationDeg ?? 0) !== 0) warnings.push({ code: "rotation_ignored", element: e.id });
      for (const c of [e.style?.color, e.style?.background, e.style?.border?.color]) if (c !== undefined && !isColour(c)) errors.push({ code: "colour", element: e.id, detail: c });
      propsChecks(e, warnings, errors);
    }
  }
  if (type === "TAX_INVOICE") taxInvoiceChecks(design, errors);
  return errors.length ? { ok: false, errors } : { ok: true, design, warnings };
}

/**
 * Replaces every brand token (`brand.primary`, ...) with its colour, so a finalized snapshot no
 * longer depends on the brand kit. Unset tokens are left for the host, which treats them as unset.
 */
export function resolveBrandTokens<T>(value: T, brand: Brand | undefined): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return brandKey(v) ? (resolveColour(v, brand) ?? v) : v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

/** Content hashes of every image the design references (image elements and logo slots). */
export function referencedAssets(design: Design): string[] {
  const out = new Set<string>();
  for (const e of [...design.firstPage.elements, ...design.continuation.elements]) {
    const props = e.props;
    if (props && typeof props === "object" && "asset" in props) {
      const asset = props.asset;
      if (typeof asset === "string" && SHA.test(asset)) out.add(asset);
    }
  }
  return [...out].sort();
}
