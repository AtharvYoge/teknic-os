import { useId } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import {
  MACHINE_NAMES,
  basicOnlyAllowed,
  emptySpiralInput,
  layoutOf,
  type MachineKind,
  type DocumentDraftInput,
  type DocumentType,
  type DraftLineInput,
  type SpiralInput,
  type SpiralHighlight,
} from "../domain/model";
import { Field, controlClass, textareaClass } from "./shared";

/** The one priced line a new Spiral or Slicer document starts with; the items panel edits its price, HSN and GST. */
export function spiralMachineLine(machine: MachineKind = "SPIRAL"): DraftLineInput {
  return {
    productId: null,
    sourceLineId: null,
    productName: MACHINE_NAMES[machine],
    description: null,
    hsnSac: null,
    unit: null,
    approvedPricePaise: null,
    gstRateBp: 1800,
    quantity: "1",
    unitPrice: "",
    discountKind: "NONE",
    discountValue: "",
  };
}

/**
 * Document layout choice and, in the Spiral Machinery or Slicer layout, its specification rows (Description |
 * Type, no prices), Kind Attn., discussion date, note and the "show only basic cost" choice.
 * Prices, HSN/SAC and GST stay on the ordinary item line, so the calculation engine is unchanged.
 */
export function SpiralPanel({
  type,
  input,
  patch,
  errorAt,
}: {
  type: DocumentType;
  input: DocumentDraftInput;
  patch: (partial: Partial<DocumentDraftInput>) => void;
  errorAt: (path: string) => string | undefined;
}) {
  const { t } = useTranslation();
  const id = useId();
  const spiral = input.spiral ?? null;
  const set = (partial: Partial<SpiralInput>) => {
    if (spiral) patch({ spiral: { ...spiral, ...partial } });
  };
  const rows = spiral?.rows ?? [];
  const setRow = (index: number, partial: Partial<SpiralInput["rows"][number]>) => {
    set({ rows: rows.map((row, i) => (i === index ? { ...row, ...partial } : row)) });
  };
  const move = (index: number, by: number) => {
    const target = index + by;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    const [row] = next.splice(index, 1);
    if (row) next.splice(target, 0, row);
    set({ rows: next });
  };
  const highlights = spiral?.highlights ?? [];
  const setHighlight = (index: number, partial: Partial<SpiralHighlight>) => {
    set({ highlights: highlights.map((item, i) => (i === index ? { ...item, ...partial } : item)) });
  };
  const allowed = basicOnlyAllowed(type);

  return (
    <Panel title={t("documents.spiral.title")}>
      <Field id={`${id}-layout`} label={t("documents.spiral.layout")}>
        <select
          id={`${id}-layout`}
          value={layoutOf(spiral)}
          onChange={(event) => {
            const value = event.target.value;
            if (value !== "SPIRAL" && value !== "SLICER") {
              patch({ spiral: null });
              return;
            }
            if (spiral) {
              // Spiral <-> Slicer keeps everything typed; an untouched machine line takes the new name.
              const [only] = input.lines;
              const renamed =
                input.lines.length === 1 && only && only.productId === null && only.productName === MACHINE_NAMES[layoutOf(spiral) === "SLICER" ? "SLICER" : "SPIRAL"]
                  ? { lines: [{ ...only, productName: MACHINE_NAMES[value] }] }
                  : {};
              const next: SpiralInput = { ...spiral };
              delete next.machine;
              if (value === "SLICER") next.machine = value;
              patch({ spiral: next, ...renamed });
              return;
            }
            patch({ spiral: emptySpiralInput(value), ...(input.lines.length === 0 ? { lines: [spiralMachineLine(value)] } : {}) });
          }}
          className={`${controlClass(false)} max-w-xs`}
        >
          <option value="STANDARD">{t("documents.spiral.standard")}</option>
          <option value="SPIRAL">{t("documents.spiral.spiral")}</option>
          <option value="SLICER">{t("documents.spiral.slicer")}</option>
        </select>
      </Field>
      {spiral && (
        <div className="mt-3 flex flex-col gap-3">
          <p className="text-zinc-500">{t("documents.spiral.priceHint")}</p>
          <Field id={`${id}-machine`} label={t("documents.spiral.machineName")} error={errorAt("spiral.machineName")}>
            <input
              id={`${id}-machine`}
              value={spiral.machineName ?? ""}
              onChange={(event) => {
                set({ machineName: event.target.value });
              }}
              className={controlClass(false)}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field id={`${id}-attn`} label={t("documents.spiral.kindAttn")} error={errorAt("spiral.kindAttn")}>
              <input
                id={`${id}-attn`}
                value={spiral.kindAttn}
                onChange={(event) => {
                  set({ kindAttn: event.target.value });
                }}
                className={controlClass(false)}
              />
            </Field>
            <Field id={`${id}-date`} label={t("documents.spiral.discussionDate")} error={errorAt("spiral.discussionDate")}>
              <input
                id={`${id}-date`}
                type="date"
                value={spiral.discussionDate}
                onChange={(event) => {
                  set({ discussionDate: event.target.value });
                }}
                className={controlClass(false)}
              />
            </Field>
          </div>
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-left text-zinc-500">
                <th className="w-12 py-1">{t("documents.spiral.no")}</th>
                <th className="py-1">{t("documents.spiral.description")}</th>
                <th className="py-1">{t("documents.spiral.type")}</th>
                <th className="w-28" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index} className="align-top">
                  <td className="py-1 tabular-nums">{index + 1}.</td>
                  <td className="py-1 pr-2">
                    <textarea
                      aria-label={t("documents.spiral.rowDescription", { no: index + 1 })}
                      value={row.description}
                      onChange={(event) => {
                        setRow(index, { description: event.target.value });
                      }}
                      className={textareaClass}
                    />
                  </td>
                  <td className="py-1 pr-2">
                    <textarea
                      aria-label={t("documents.spiral.rowType", { no: index + 1 })}
                      value={row.type}
                      onChange={(event) => {
                        setRow(index, { type: event.target.value });
                      }}
                      className={textareaClass}
                    />
                  </td>
                  <td className="py-1">
                    <div className="flex gap-1">
                      <Button aria-label={t("documents.spiral.up", { no: index + 1 })} disabled={index === 0} onClick={() => { move(index, -1); }}>
                        <ArrowUp size={14} />
                      </Button>
                      <Button aria-label={t("documents.spiral.down", { no: index + 1 })} disabled={index === rows.length - 1} onClick={() => { move(index, 1); }}>
                        <ArrowDown size={14} />
                      </Button>
                      <Button aria-label={t("documents.spiral.remove", { no: index + 1 })} onClick={() => { set({ rows: rows.filter((_, i) => i !== index) }); }}>
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div>
            <Button onClick={() => { set({ rows: [...rows, { description: "", type: "" }] }); }}>
              <Plus size={14} /> {t("documents.spiral.addRow")}
            </Button>
          </div>
          <Field id={`${id}-note`} label={t("documents.spiral.note")} error={errorAt("spiral.note")}>
            <textarea
              id={`${id}-note`}
              value={spiral.note}
              onChange={(event) => {
                set({ note: event.target.value });
              }}
              className={textareaClass}
            />
          </Field>
          <div className="flex flex-col gap-2">
            <span className="font-medium">{t("documents.spiral.highlights")}</span>
            <span className="text-zinc-500">{t("documents.spiral.highlightsHint")}</span>
            {highlights.map((item, index) => (
              <div key={index} className="flex gap-2">
                <input
                  aria-label={t("documents.spiral.highlightText", { no: index + 1 })}
                  value={item.text}
                  onChange={(event) => {
                    setHighlight(index, { text: event.target.value });
                  }}
                  className={controlClass(Boolean(errorAt(`spiral.highlights.${String(index)}`)))}
                />
                <select
                  aria-label={t("documents.spiral.highlightStyle", { no: index + 1 })}
                  value={item.style}
                  onChange={(event) => {
                    setHighlight(index, { style: event.target.value === "BOLD" ? "BOLD" : "HIGHLIGHT" });
                  }}
                  className={`${controlClass(false)} max-w-48`}
                >
                  <option value="HIGHLIGHT">{t("documents.spiral.styleHighlight")}</option>
                  <option value="BOLD">{t("documents.spiral.styleBold")}</option>
                </select>
                <Button aria-label={t("documents.spiral.removeHighlight", { no: index + 1 })} onClick={() => { set({ highlights: highlights.filter((_, i) => i !== index) }); }}>
                  <Trash2 size={14} />
                </Button>
              </div>
            ))}
            <div>
              <Button onClick={() => { set({ highlights: [...highlights, { text: "", style: "HIGHLIGHT" }] }); }}>
                <Plus size={14} /> {t("documents.spiral.addHighlight")}
              </Button>
            </div>
          </div>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={allowed && spiral.basicOnly}
              disabled={!allowed}
              onChange={(event) => {
                set({ basicOnly: event.target.checked });
              }}
              aria-describedby={`${id}-basic-hint`}
              className="mt-0.5"
            />
            <span>
              {t("documents.spiral.basicOnly")}
              <span id={`${id}-basic-hint`} className="block text-zinc-500">
                {allowed ? t("documents.spiral.basicOnlyHint") : t("documents.spiral.basicOnlyTaxInvoice")}
              </span>
            </span>
          </label>
        </div>
      )}
    </Panel>
  );
}
