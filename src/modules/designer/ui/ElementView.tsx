import { memo, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PLACEHOLDERS, resolveColour, type Brand, type DesignElement } from "../domain/design";
import { PT_PER_MM } from "../editor/geometry";
import { assetOf, imageFitOf } from "../editor/images";

/** What the canvas shows for the company's own blocks (the profile, or clearly fake samples). */
export interface CanvasCompany {
  name: string | null;
  addressLines: string[];
  gstin: string | null;
  bank: string | null;
  logoEn: string | null;
  logoMr: string | null;
}

const BODY_PT = 8.5;
const FONT_STACK: Record<string, string> = {
  "Noto Sans": '"Noto Sans", "Noto Sans Devanagari", system-ui, sans-serif',
  "Noto Sans Devanagari": '"Noto Sans Devanagari", "Noto Sans", system-ui, sans-serif',
};

interface Mark {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  superscript?: boolean;
  subscript?: boolean;
  color?: string;
  highlight?: string;
  fontFamily?: string;
  fontSize?: number;
  letterSpacing?: number;
}
interface Run {
  text?: string;
  placeholder?: string;
  marks?: Mark;
}
interface Paragraph {
  align?: string;
  lineHeight?: number;
  spaceBeforePt?: number;
  spaceAfterPt?: number;
  indent?: number;
  list?: string;
  level?: number;
  runs: Run[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function paragraphsOf(value: unknown): Paragraph[] | null {
  if (!isRecord(value) || !Array.isArray(value["paragraphs"])) return null;
  return value["paragraphs"].filter((p): p is Paragraph => isRecord(p) && Array.isArray(p["runs"]));
}

/** Rich text as the canvas approximates it; Typst lays out the printed text (see the design doc). */
function RichText({ paragraphs, ptPx, brand, unknownLabel }: { paragraphs: Paragraph[]; ptPx: number; brand: Brand | undefined; unknownLabel: (name: string) => string }) {
  const numbers = paragraphs.reduce<number[]>((acc, p, i) => [...acc, p.list === "numbered" ? (acc[i - 1] ?? 0) + 1 : 0], []);
  return (
    <>
      {paragraphs.map((p, pi) => {
        const marker = p.list === "bullet" ? "• " : p.list === "numbered" ? `${String(numbers[pi] ?? 1)}. ` : "";
        const style: CSSProperties = {
          textAlign: (p.align as CSSProperties["textAlign"]) ?? undefined,
          lineHeight: p.lineHeight ? String(0.6 + 0.65 * p.lineHeight) : undefined,
          marginTop: (p.spaceBeforePt ?? 0) * ptPx,
          marginBottom: (p.spaceAfterPt ?? 0) * ptPx,
          paddingLeft: ((p.indent ?? 0) + (p.list && p.list !== "none" ? (p.level ?? 1) : 0)) * 5 * ptPx * PT_PER_MM,
          minHeight: "1em",
        };
        return (
          <div key={pi} style={style}>
            {marker}
            {p.runs.map((r, ri) => {
              const m = r.marks ?? {};
              const deco = [m.underline ? "underline" : "", m.strike ? "line-through" : ""].filter(Boolean).join(" ");
              const runStyle: CSSProperties = {
                fontWeight: m.bold ? 700 : undefined,
                fontStyle: m.italic ? "italic" : undefined,
                textDecoration: deco || undefined,
                verticalAlign: m.superscript ? "super" : m.subscript ? "sub" : undefined,
                fontSize: m.superscript || m.subscript ? "0.7em" : m.fontSize ? m.fontSize * ptPx : undefined,
                color: (m.color && resolveColour(m.color, brand)) || undefined,
                backgroundColor: (m.highlight && resolveColour(m.highlight, brand)) || undefined,
                fontFamily: m.fontFamily ? FONT_STACK[m.fontFamily] : undefined,
                letterSpacing: m.letterSpacing ? m.letterSpacing * ptPx : undefined,
              };
              if (r.placeholder !== undefined) {
                const known = PLACEHOLDERS.includes(r.placeholder);
                return (
                  <span
                    key={ri}
                    style={runStyle}
                    title={known ? undefined : unknownLabel(r.placeholder)}
                    className={known ? "rounded-sm bg-sky-100/80 text-sky-900" : "rounded-sm bg-red-100 text-red-800 underline decoration-dotted"}
                  >
                    {`{{${r.placeholder}}}`}
                  </span>
                );
              }
              return (
                <span key={ri} style={runStyle}>
                  {r.text}
                </span>
              );
            })}
          </div>
        );
      })}
    </>
  );
}

function stroke(props: unknown, ptPx: number, brand: Brand | undefined): { width: number; color: string; style: string } {
  const s = isRecord(props) && isRecord(props["stroke"]) ? props["stroke"] : null;
  const width = typeof s?.["widthPt"] === "number" ? s["widthPt"] : 0.8;
  const color = (typeof s?.["color"] === "string" && resolveColour(s["color"], brand)) || "#000000";
  const style = typeof s?.["style"] === "string" ? s["style"] : "solid";
  return { width: Math.max(1, width * ptPx), color, style };
}

export interface ElementViewProps {
  element: DesignElement;
  /** Screen pixels per millimetre. */
  scale: number;
  brand: Brand | undefined;
  company: CanvasCompany;
  /** Data URL of a stored or new asset, by hash. */
  assetUrl: (sha256: string) => string | null;
  /** Highlighted as the target of an image being dragged. */
  dropTarget: boolean;
}

/** One element on the artboard, at true millimetre scale. */
export const ElementView = memo(function ElementView({ element: e, scale, brand, company, assetUrl, dropTarget }: ElementViewProps) {
  const { t } = useTranslation();
  const ptPx = scale / PT_PER_MM;
  const st = e.style ?? {};
  const fontPt = st.fontSize ?? BODY_PT;
  const colour = (st.color && resolveColour(st.color, brand)) || "#000000";
  const background = (st.background && resolveColour(st.background, brand)) || undefined;
  const border = st.border ? `${String(Math.max(1, st.border.widthPt * ptPx))}px ${st.border.style} ${resolveColour(st.border.color, brand) ?? "#000000"}` : undefined;
  const box: CSSProperties = {
    position: "absolute",
    left: e.xMm * scale,
    top: e.yMm * scale,
    width: e.wMm * scale,
    height: e.hMm * scale,
    transform: e.rotationDeg ? `rotate(${String(e.rotationDeg)}deg)` : undefined,
    opacity: st.opacity,
    color: colour,
    fontSize: fontPt * ptPx,
    fontWeight: st.fontWeight === "bold" ? 700 : 400,
    fontFamily: FONT_STACK[st.fontFamily ?? "Noto Sans"],
    textAlign: st.align,
    lineHeight: 1.25,
    padding: st.paddingMm ? st.paddingMm * scale : undefined,
    background,
    border,
    borderRadius: st.cornerRadiusMm ? st.cornerRadiusMm * scale : undefined,
    boxSizing: "border-box",
    outline: dropTarget ? "2px solid #0284c7" : undefined,
    outlineOffset: dropTarget ? 1 : undefined,
  };
  const label = t(`designer.elements.${e.type}`);
  const muted = "text-zinc-500";
  const block = (heading: string, lines: ReactNode[]) => (
    <div className="h-full overflow-hidden">
      <div className="font-bold">{heading}</div>
      {lines.map((line, i) => (
        <div key={i} className={muted}>
          {line}
        </div>
      ))}
    </div>
  );

  let content: ReactNode = null;
  switch (e.type) {
    case "logoEnglish":
    case "logoMarathi": {
      const own = assetOf(e);
      const url = own ? assetUrl(own) : e.type === "logoEnglish" ? company.logoEn : company.logoMr;
      content = url ? (
        <img src={url} alt="" draggable={false} className="pointer-events-none h-full w-full object-contain object-left" />
      ) : (
        <div className="flex h-full items-center justify-center border border-dashed border-zinc-300 text-center text-zinc-400" style={{ fontSize: 7 * ptPx }}>
          {label}
          <br />
          {t("designer.sample.noLogo")}
        </div>
      );
      break;
    }
    case "companyInfo":
      content = (
        <div className="h-full overflow-hidden">
          <div className="font-bold" style={{ fontSize: (fontPt * 14) / 8.5 * ptPx }}>
            {company.name ?? t("designer.sample.company")}
          </div>
          {(company.addressLines.length ? company.addressLines : [t("designer.sample.address")]).map((line, i) => (
            <div key={i}>{line}</div>
          ))}
          <div>{company.gstin ? `GSTIN ${company.gstin}` : t("designer.sample.gstin")}</div>
        </div>
      );
      break;
    case "docMeta":
      content = block(t(`designer.elements.docMeta`), [t("designer.sample.docNumber"), t("designer.sample.docDate")]);
      break;
    case "billTo":
    case "shipTo":
      content = block(label, [t("designer.sample.customer"), t("designer.sample.customerAddress")]);
      break;
    case "kindAttn":
      content = block(label, [t("designer.sample.attention")]);
      break;
    case "itemsTable":
    case "spiralSpecTable":
    case "hsnSummary": {
      const props = isRecord(e.props) ? e.props : {};
      const columns =
        e.type === "itemsTable" && Array.isArray(props["columns"])
          ? props["columns"].filter((c): c is { key: string; width: number } => isRecord(c) && typeof c["key"] === "string" && typeof c["width"] === "number")
          : [
              { key: "description", width: 1 },
              { key: "hsn", width: 0 },
              { key: "taxable", width: 0 },
              { key: "gst", width: 0 },
            ];
      const fill = (typeof props["headerFill"] === "string" && resolveColour(props["headerFill"], brand)) || "#E4E4E7";
      const grid = { display: "grid", gridTemplateColumns: columns.map((c) => (c.width > 0 ? `${String(c.width)}fr` : "auto")).join(" ") };
      content = (
        <div className="h-full overflow-hidden">
          {e.type !== "itemsTable" && <div className="font-bold">{label}</div>}
          <div style={{ ...grid, background: fill }} className="font-bold">
            {columns.map((c) => (
              <div key={c.key} className="truncate border border-zinc-300 px-0.5">
                {t(`designer.columns.${c.key as "no"}`)}
              </div>
            ))}
          </div>
          {[1, 2].map((row) => (
            <div key={row} style={{ ...grid, background: props["zebra"] === true && row % 2 === 0 ? "#F4F4F5" : undefined }} className={muted}>
              {columns.map((c) => (
                <div key={c.key} className="truncate border border-zinc-200 px-0.5">
                  {c.key === "description" ? t("designer.sample.item") : c.key === "no" ? row : "—"}
                </div>
              ))}
            </div>
          ))}
        </div>
      );
      break;
    }
    case "totals":
      content = block(label, [t("designer.sample.subtotal"), t("designer.sample.gst"), t("designer.sample.grandTotal")]);
      break;
    case "amountInWords":
      content = <div className="h-full overflow-hidden italic">{t("designer.sample.words")}</div>;
      break;
    case "bankDetails":
      content = block(label, [company.bank ?? t("designer.sample.bank")]);
      break;
    case "notes":
      content = block(label, [t("designer.sample.notes")]);
      break;
    case "termsQr":
      content = block(t("designer.sample.terms"), ["▣"]);
      break;
    case "signature":
      content = (
        <div className="flex h-full flex-col justify-between text-right">
          <div className="font-bold">{company.name ?? t("designer.sample.company")}</div>
          <div className={muted}>{t("designer.sample.signatory")}</div>
        </div>
      );
      break;
    case "text": {
      const paragraphs = isRecord(e.props) ? paragraphsOf(e.props["content"]) : null;
      content = (
        <div className="h-full overflow-hidden">
          {paragraphs && <RichText paragraphs={paragraphs} ptPx={ptPx} brand={brand} unknownLabel={(name) => t("designer.canvas.unknownPlaceholder", { name })} />}
        </div>
      );
      break;
    }
    case "image": {
      const sha = assetOf(e);
      const url = sha ? assetUrl(sha) : null;
      const fit = imageFitOf(e);
      content = url ? (
        <img
          src={url}
          alt=""
          draggable={false}
          className="pointer-events-none"
          style={fit === "original" ? { width: "100%", height: "auto" } : { width: "100%", height: "100%", objectFit: fit === "fill" ? "cover" : "contain" }}
        />
      ) : (
        <div className="h-full border border-dashed border-zinc-300" />
      );
      break;
    }
    case "line":
    case "divider": {
      const s = stroke(e.props, ptPx, brand);
      content = <div style={{ position: "absolute", left: 0, right: 0, top: "50%", borderTop: `${String(s.width)}px ${s.style} ${s.color}`, transform: "translateY(-50%)" }} />;
      break;
    }
    case "rectangle": {
      const s = stroke(e.props, ptPx, brand);
      content = <div style={{ position: "absolute", inset: 0, border: `${String(s.width)}px ${s.style} ${s.color}`, borderRadius: box.borderRadius }} />;
      break;
    }
    case "headerBand":
      content = <div className="absolute inset-0 border border-dashed border-sky-300" />;
      break;
  }

  return (
    <div data-element-id={e.id} aria-label={e.name || label} style={{ ...box, overflow: e.type === "image" || e.type === "logoEnglish" || e.type === "logoMarathi" ? "hidden" : undefined }}>
      {content}
    </div>
  );
});
