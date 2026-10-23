import type { ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { ELEMENT_TYPES, type DesignElement, type RichText } from "../domain/design";
import { HEADER_LAYOUTS } from "../editor/arrange";
import type { Editor, EditorState, Refusal } from "../editor/editor";
import { changeCase, clearFormatting, contentOf, fromClipboard, toggleMark, whole } from "../editor/rich-text";

const LIBRARY = ELEMENT_TYPES.filter((type) => type !== "text" && type !== "image" && type !== "line" && type !== "rectangle" && type !== "divider");
const COLUMNS = ["no", "description", "hsn", "quantity", "unit", "rate", "discount", "taxable", "gst", "amount"] as const;

type Refused = { id: string; reason: Refusal }[];

const numberField = (value: string) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

function columnsOf(element: DesignElement): { key: (typeof COLUMNS)[number]; width: number }[] {
  const props = element.props;
  if (!props || typeof props !== "object" || !("columns" in props) || !Array.isArray(props.columns)) return [];
  return props.columns.flatMap((column) => {
    if (!column || typeof column !== "object") return [];
    const record = column as Record<string, unknown>;
    const key = record["key"];
    const width = record["width"];
    if (typeof key !== "string" || typeof width !== "number" || !COLUMNS.includes(key as (typeof COLUMNS)[number])) return [];
    return [{ key: key as (typeof COLUMNS)[number], width }];
  });
}

/** Element library, layers and the page switcher. */
export function LibraryColumn({ editor, state, readOnly }: { editor: Editor; state: EditorState; readOnly: boolean }) {
  const { t } = useTranslation();
  const elements = state.surface === "continuation" ? state.design.continuation.elements : state.design.firstPage.elements;
  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col text-zinc-600">
        {t("designer.layout")}
        <select
          aria-label={t("designer.panels.firstPage")}
          className="h-8 rounded border border-zinc-300 bg-white px-2 text-zinc-900"
          value={state.surface}
          onChange={(event) => {
            editor.setSurface(event.target.value === "continuation" ? "continuation" : "first");
          }}
        >
          <option value="first">{t("designer.panels.firstPage")}</option>
          <option value="continuation">{t("designer.panels.continuation")}</option>
        </select>
      </label>
      <label className="flex items-center gap-1">
        <input
          type="checkbox"
          checked={state.design.continuation.repeatHeader}
          disabled={readOnly}
          onChange={(event) => {
            editor.setRepeatHeader(event.target.checked);
          }}
        />
        {t("designer.panels.repeatHeader")}
      </label>
      <section aria-label={t("designer.panels.library")} className="flex flex-col gap-1">
        <h3 className="font-semibold text-zinc-900">{t("designer.panels.library")}</h3>
        <div className="flex flex-col gap-1">
          {LIBRARY.map((type) => (
            <Button
              key={type}
              variant="ghost"
              disabled={readOnly}
              onClick={() => {
                editor.addBlock(type, { x: 105, y: 148 }, t(`designer.elements.${type}`));
              }}
            >
              {t(`designer.elements.${type}`)}
            </Button>
          ))}
        </div>
      </section>
      <section aria-label={t("designer.panels.layers")} className="flex flex-col gap-1">
        <h3 className="font-semibold text-zinc-900">{t("designer.panels.layers")}</h3>
        <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
          {[...elements].reverse().map((element) => (
            <li key={element.id}>
              <button
                type="button"
                aria-pressed={state.selection.includes(element.id)}
                onClick={() => {
                  editor.select([element.id]);
                }}
                className={`w-full truncate rounded px-2 py-1 text-left ${state.selection.includes(element.id) ? "bg-sky-100 text-sky-950" : "hover:bg-zinc-100"} ${element.hidden ? "text-zinc-400 line-through" : ""}`}
              >
                {element.name || t(`designer.elements.${element.type}`)}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** Position, lock, hide, alignment and header layouts for the selection. */
export function InspectorColumn({
  editor,
  state,
  readOnly,
  onRefused,
}: {
  editor: Editor;
  state: EditorState;
  readOnly: boolean;
  onRefused: (refused: Refused) => void;
}) {
  const { t } = useTranslation();
  const elements = state.surface === "continuation" ? state.design.continuation.elements : state.design.firstPage.elements;
  const selected = elements.filter((element) => state.selection.includes(element.id));
  const single = selected.length === 1 ? selected[0] : undefined;
  const patch = (id: string, next: Partial<DesignElement>) => {
    if (!readOnly) editor.update(id, next);
  };
  const setMm = (field: "xMm" | "yMm" | "wMm" | "hMm") => (event: ChangeEvent<HTMLInputElement>) => {
    if (!single) return;
    const value = numberField(event.target.value);
    if (value === null) return;
    editor.setRects({ [single.id]: { x: field === "xMm" ? value : single.xMm, y: field === "yMm" ? value : single.yMm, w: field === "wMm" ? value : single.wMm, h: field === "hMm" ? value : single.hMm } });
  };
  const columns = single?.type === "itemsTable" ? columnsOf(single) : [];
  const textFit = single?.type === "text" && single.props && typeof single.props === "object" && "fit" in single.props ? single.props.fit : undefined;
  return (
    <div className="flex flex-col gap-3">
      <section aria-label={t("designer.header.title")} className="flex flex-col gap-1">
        <h3 className="font-semibold text-zinc-900">{t("designer.header.title")}</h3>
        <div className="flex flex-col gap-1">
          {HEADER_LAYOUTS.map((layout) => (
            <Button
              key={layout}
              variant="ghost"
              disabled={readOnly}
              onClick={() => {
                editor.applyHeader(layout);
              }}
            >
              {t(`designer.header.${layout}`)}
            </Button>
          ))}
        </div>
      </section>
      <section aria-label={t("designer.panels.inspector")} className="flex flex-col gap-2">
        <h3 className="font-semibold text-zinc-900">{t("designer.panels.inspector")}</h3>
        {selected.length === 0 && <p className="text-xs text-zinc-500">{t("designer.panels.empty")}</p>}
        {selected.length > 1 && !readOnly && (
          <div className="flex flex-wrap gap-1">
            <Button variant="ghost" onClick={() => { editor.group(); }}>{t("designer.panels.group")}</Button>
            <Button variant="ghost" onClick={() => { editor.ungroup(); }}>{t("designer.panels.ungroup")}</Button>
            <Button variant="ghost" onClick={() => { editor.align("left"); }}>{t("designer.panels.alignLeft")}</Button>
            <Button variant="ghost" onClick={() => { editor.align("top"); }}>{t("designer.panels.alignTop")}</Button>
            <Button variant="ghost" onClick={() => { editor.distribute("x"); }}>{t("designer.panels.distributeH")}</Button>
            <Button variant="ghost" onClick={() => { editor.distribute("y"); }}>{t("designer.panels.distributeV")}</Button>
            <Button variant="ghost" onClick={() => { editor.reorder("front"); }}>{t("designer.panels.front")}</Button>
            <Button variant="ghost" onClick={() => { editor.reorder("back"); }}>{t("designer.panels.back")}</Button>
          </div>
        )}
        {single && (
          <div className="flex flex-col gap-2">
            <label className="flex flex-col text-zinc-600">
              {t("designer.panels.name")}
              <input className="h-8 rounded border border-zinc-300 px-2 text-zinc-900" value={single.name} disabled={readOnly} onChange={(event) => { patch(single.id, { name: event.target.value }); }} />
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(["xMm", "yMm", "wMm", "hMm"] as const).map((field) => (
                <label key={field} className="flex flex-col text-zinc-600">
                  {t(`designer.panels.${field === "xMm" ? "x" : field === "yMm" ? "y" : field === "wMm" ? "w" : "h"}`)}
                  <input className="h-8 rounded border border-zinc-300 px-2 text-zinc-900" type="number" value={single[field]} disabled={readOnly || Boolean(single.locked)} onChange={setMm(field)} />
                </label>
              ))}
            </div>
            {!readOnly && (
              <div className="flex flex-wrap gap-1">
                <Button variant="ghost" onClick={() => { editor.setLocked(single.id, !single.locked); }}>{t("designer.panels.lock")}</Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    if (single.hidden) editor.update(single.id, { hidden: undefined });
                    else onRefused(editor.setHidden(single.id).refused);
                  }}
                >
                  {single.hidden ? t("designer.panels.show") : t("designer.panels.hide")}
                </Button>
              </div>
            )}
            {single.type === "text" && !readOnly && contentOf(single.props) && (
              <TextSection editor={editor} id={single.id} content={contentOf(single.props) ?? { paragraphs: [] }} />
            )}
            {single.type === "text" && !readOnly && (
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={Boolean(textFit && typeof textFit === "object" && "mode" in textFit && textFit.mode === "shrink")}
                  onChange={(event) => {
                    editor.setTextFit(single.id, event.target.checked ? { mode: "shrink", minSize: 6, maxLines: 4 } : { mode: "none" });
                  }}
                />
                {t("designer.header.fit")}
              </label>
            )}
            {single.type === "itemsTable" && (
              <ul className="flex flex-col gap-1">
                {COLUMNS.map((key) => {
                  const on = columns.some((column) => column.key === key);
                  const required = state.documentType === "TAX_INVOICE" && (key === "hsn" || key === "gst");
                  return (
                    <li key={key}>
                      <label className="flex items-center gap-1" title={required ? t("designer.panels.requiredColumn") : undefined}>
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={readOnly || (required && on)}
                          onChange={() => {
                            const next = on ? columns.filter((column) => column.key !== key) : [...columns, { key, width: 20 }];
                            editor.update(single.id, { props: { ...(typeof single.props === "object" && single.props ? single.props : {}), columns: next } });
                          }}
                        />
                        {t(`designer.columns.${key}`)}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function TextSection({ editor, id, content }: { editor: Editor; id: string; content: RichText }) {
  const { t } = useTranslation();
  const plain = content.paragraphs.map((paragraph) => paragraph.runs.map((run) => run.text ?? "").join("")).join("\n");
  const devanagari = /[\u0900-\u097F]/.test(plain) || content.paragraphs.some((paragraph) => paragraph.runs.some((run) => run.marks?.fontFamily === "Noto Sans Devanagari"));
  const apply = (mark: "bold" | "italic" | "underline" | "strike") => {
    const range = whole(content);
    editor.editText(id, toggleMark(content, range.from, range.to, mark).text);
  };
  return (
    <div className="flex flex-col gap-1" role="group" aria-label={t("designer.text.label")}>
      {(["bold", "italic", "underline", "strike"] as const).map((mark) => (
        <Button
          key={mark}
          variant="ghost"
          disabled={mark === "italic" && devanagari}
          title={mark === "italic" && devanagari ? t("designer.text.italicUnavailable") : undefined}
          onClick={() => {
            apply(mark);
          }}
        >
          {t(`designer.text.${mark}`)}
        </Button>
      ))}
      <Button variant="ghost" onClick={() => { const range = whole(content); editor.editText(id, clearFormatting(content, range.from, range.to)); }}>
        {t("designer.text.clear")}
      </Button>
      <Button variant="ghost" onClick={() => { const range = whole(content); editor.editText(id, changeCase(content, range.from, range.to, "upper")); }}>
        {t("designer.text.upper")}
      </Button>
      <label className="flex flex-col text-zinc-600">
        {t("designer.text.words")}
        <textarea
          className="min-h-16 rounded border border-zinc-300 px-2 py-1 text-zinc-900"
          value={plain}
          onChange={(event) => {
            editor.editText(id, fromClipboard(event.target.value));
          }}
          onKeyDown={(event) => {
            if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "b") return;
            event.preventDefault();
            apply("bold");
          }}
        />
      </label>
    </div>
  );
}
