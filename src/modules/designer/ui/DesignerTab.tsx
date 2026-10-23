import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/app-context";
import { useIsOwner } from "@/app/session-context";
import { Button } from "@/components/ui/Button";
import { AppError } from "@/core/errors";
import { hostMessage, onFileDrag } from "@/core/platform";
import { logger } from "@/core/logging";
import type { CompanyProfile } from "@/modules/company";
import { LogoCropDialog } from "@/modules/company/ui/LogoCropDialog";
import { canvasCropper } from "@/modules/company/ui/logo-crop";
import type { DesignDocumentType, DesignIssue, DesignLayout } from "../domain/design";
import { BUILT_IN_TEMPLATES, builtInTemplate } from "../application/templates";
import { CLASSIC_DESIGN } from "../domain/design";
import { createEditor, type Editor, type Refusal } from "../editor/editor";
import type { Point } from "../editor/geometry";
import { isFlatGraphic, removeFlatBackground } from "../editor/cutout";
import { assetOf, dataUrl, dropTargetAt, imageFitOf, isImageLike, isLogoSlot, problemOfHostMessage, type ImageMode } from "../editor/images";
import { DesignCanvas, nextZoom, type CanvasHandle } from "./DesignCanvas";
import { InspectorColumn, LibraryColumn } from "./DesignerPanels";
import { ElementView } from "./ElementView";
import type { CanvasCompany } from "./ElementView";
import { assetFromBase64, assetFromFile, type ImageResult } from "./image-input";
import { useEditorState } from "./use-editor";

const TYPES: readonly DesignDocumentType[] = ["QUOTATION", "PROFORMA_INVOICE", "TAX_INVOICE"];
const LAYOUTS: readonly DesignLayout[] = ["STANDARD", "SPIRAL"];
const MODES: readonly ImageMode[] = ["fit", "fill", "original"];
/** Images placed from one drop or paste, at most. */
export const MAX_DROP_FILES = 8;
const DROP_STEP_MM = 5;
/** A library item must move this far before it counts as a drag. */
const DRAG_START_PX = 4;

type Message = { kind: "info" | "error"; text: string } | null;

type TrayItem = { key: string; label: string; url: string; kind: "company"; slot: "logoEnglish" | "logoMarathi"; logo: { mediaType: string; dataBase64: string } } | { key: string; label: string; url: string; kind: "asset"; sha256: string };

function canvasCompany(profile: CompanyProfile | null): CanvasCompany {
  if (!profile) return { name: null, addressLines: [], gstin: null, bank: null, logoEn: null, logoMr: null };
  const a = profile.registeredAddress;
  const lines = a ? [a.line1, a.line2, a.line3, `${a.city}, ${a.state} ${a.pincode}`].filter((l): l is string => Boolean(l)) : [];
  const b = profile.bankAccount;
  return {
    name: profile.tradeName ?? profile.legalName,
    addressLines: lines,
    gstin: profile.gstin,
    bank: b ? `${b.bankName} · A/c ${b.accountNumber} · IFSC ${b.ifsc}` : null,
    logoEn: profile.logo ? dataUrl(profile.logo) : null,
    logoMr: profile.logoMr ? dataUrl(profile.logoMr) : null,
  };
}

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** The Document Designer: one design per document type and layout, edited on an A4 canvas. */
export default function DesignerTab() {
  const { t } = useTranslation();
  const { designer, company } = useServices();
  const owner = useIsOwner();
  const [type, setType] = useState<DesignDocumentType>("QUOTATION");
  const [layout, setLayout] = useState<DesignLayout>("STANDARD");
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState<{ editor: Editor; stored: boolean; refused: DesignIssue[] | null } | null>(null);
  const [failed, setFailed] = useState(false);
  const [profile, setProfile] = useState<CompanyProfile | null>(null);
  const [library, setLibrary] = useState<TrayItem[]>([]);

  useEffect(() => {
    let cancelled = false;
    void designer.load(type, layout).then(
      (result) => {
        if (cancelled) return;
        setFailed(false);
        setLoaded({ editor: createEditor(result.design, { documentType: type, readOnly: !owner, assets: result.assets }), stored: result.stored, refused: result.refused });
      },
      (cause: unknown) => {
        if (cancelled) return;
        logger.error("Could not load the document design", { cause: String(cause) });
        setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [designer, type, layout, owner, reload]);

  useEffect(() => {
    let cancelled = false;
    void company.current().then(
      (p) => {
        if (!cancelled) setProfile(p);
      },
      () => undefined,
    );
    void designer.libraryAssets().then(
      (assets) => {
        if (!cancelled) setLibrary(assets.map((a) => ({ key: a.sha256, label: a.name ?? a.sha256.slice(0, 8), url: dataUrl(a), kind: "asset", sha256: a.sha256 })));
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [company, designer, reload]);

  if (failed) return <p role="alert" className="text-red-700">{t("designer.loadFailed")}</p>;
  if (!loaded) return <p className="text-zinc-500">{t("designer.loading")}</p>;
  return (
    <DesignerWorkspace
      key={`${type}/${layout}/${String(reload)}`}
      loaded={loaded}
      type={type}
      layout={layout}
      profile={profile}
      library={library}
      onChoose={(nextType, nextLayout) => {
        if (loaded.editor.getState().dirty && !window.confirm(t("designer.confirmDiscard"))) return;
        setLoaded(null);
        setType(nextType);
        setLayout(nextLayout);
      }}
      onReload={() => {
        setLoaded(null);
        setReload((n) => n + 1);
      }}
    />
  );
}

function DesignerWorkspace({
  loaded,
  type,
  layout,
  profile,
  library,
  onChoose,
  onReload,
}: {
  loaded: { editor: Editor; stored: boolean; refused: DesignIssue[] | null };
  type: DesignDocumentType;
  layout: DesignLayout;
  profile: CompanyProfile | null;
  library: TrayItem[];
  onChoose: (type: DesignDocumentType, layout: DesignLayout) => void;
  onReload: () => void;
}) {
  const { t } = useTranslation();
  const { designer } = useServices();
  const editor = loaded.editor;
  const state = useEditorState(editor);
  const canvas = useRef<CanvasHandle>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [zoom, setZoom] = useState(1);
  const [grid, setGrid] = useState(false);
  const [snapping, setSnapping] = useState(true);
  const [dropMode, setDropMode] = useState<ImageMode>("fit");
  const [message, setMessage] = useState<Message>(null);
  const [saving, setSaving] = useState(false);
  const [stored, setStored] = useState(loaded.stored);
  const [cropping, setCropping] = useState<string | null>(null);
  const [hint, setHint] = useState<Point | null>(null);
  const [samples, setSamples] = useState(false);
  const [templates, setTemplates] = useState<{ id: string; name: string }[]>([]);
  const [ghost, setGhost] = useState<{ url: string; x: number; y: number } | null>(null);
  const company = useMemo(() => canvasCompany(profile), [profile]);
  const readOnly = state.readOnly;

  useEffect(() => {
    canvas.current?.fit();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void designer.templates().then(
      (rows) => {
        if (!cancelled) setTemplates(rows);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [designer, state.dirty]);

  const nameOf = useCallback((id: string) => {
    const e = editor.getState().design.firstPage.elements.find((x) => x.id === id);
    return e ? e.name || t(`designer.elements.${e.type}`) : id;
  }, [editor, t]);

  const reportRefused = useCallback(
    (refused: { id: string; reason: Refusal }[]) => {
      if (refused.length === 0) return;
      setMessage({ kind: "error", text: refused.map((r) => t(`designer.refused.${r.reason}`, { name: nameOf(r.id) })).join(" ") });
    },
    [nameOf, t],
  );

  const problemText = useCallback((result: Extract<ImageResult, { ok: false }>) => t(`designer.drop.errors.${result.problem}`, { name: result.name }), [t]);

  /** Places checked images: at `at` (one below the other), or for a paste over the selected image. */
  const placeImages = useCallback(
    (results: ImageResult[], at: Point | null, extra: string[] = []) => {
      const errors = [...extra];
      let offset = 0;
      for (const result of results) {
        if (!result.ok) {
          errors.push(problemText(result));
          continue;
        }
        editor.addAsset(result.asset);
        const now = editor.getState();
        const target = now.selection.length === 1 ? now.design.firstPage.elements.find((e) => e.id === now.selection[0]) : undefined;
        if (at === null && target && isImageLike(target) && !target.locked && offset === 0) {
          editor.setAsset(target.id, result.asset.sha256);
        } else {
          const point = at ?? canvas.current?.centre() ?? { x: 105, y: 148 };
          editor.dropImage(result.asset.sha256, { x: point.x + offset, y: point.y + offset }, dropMode, t("designer.names.image"));
        }
        offset += DROP_STEP_MM;
      }
      setMessage(errors.length ? { kind: "error", text: errors.join(" ") } : null);
      canvas.current?.focus();
    },
    [dropMode, editor, problemText, t],
  );

  const onFiles = useCallback(
    async (files: File[], at: Point | null) => {
      if (readOnly) return;
      const extra = files.length > MAX_DROP_FILES ? [t("designer.drop.many", { count: MAX_DROP_FILES })] : [];
      const results = await Promise.all(files.slice(0, MAX_DROP_FILES).map(assetFromFile));
      placeImages(results, at, extra);
    },
    [placeImages, readOnly, t],
  );

  // Files dragged in from the desktop arrive through the host, not as HTML drop events.
  const dropPaths = useCallback(
    async (paths: string[], at: Point) => {
      const read = designer.readDroppedImage;
      if (!read || readOnly) return;
      const extra = paths.length > MAX_DROP_FILES ? [t("designer.drop.many", { count: MAX_DROP_FILES })] : [];
      const results = await Promise.all(
        paths.slice(0, MAX_DROP_FILES).map(async (path): Promise<ImageResult> => {
          try {
            const image = await read(path);
            return await assetFromBase64(image.dataBase64, image.mediaType, image.name);
          } catch (cause) {
            return { ok: false, name: baseName(path), problem: problemOfHostMessage(hostMessage(cause)) };
          }
        }),
      );
      placeImages(results, at, extra);
    },
    [designer, placeImages, readOnly, t],
  );
  useEffect(
    () =>
      onFileDrag((event) => {
        if (event.type === "leave") {
          setHint(null);
          return;
        }
        const at = canvas.current?.pageAt(event.x, event.y) ?? null;
        if (event.type === "over") setHint(at);
        else {
          setHint(null);
          if (at) void dropPaths(event.paths, at);
        }
      }),
    [dropPaths],
  );

  const placeTrayItem = async (item: TrayItem, at: Point) => {
    if (item.kind === "asset") {
      editor.dropImage(item.sha256, at, dropMode, t("designer.names.image"));
      return;
    }
    const target = dropTargetAt(editor.getState().design, at);
    const slot = target.kind === "slot" ? editor.getState().design.firstPage.elements.find((e) => e.id === target.id) : undefined;
    if (slot?.type === item.slot) {
      editor.setAsset(slot.id, null);
      editor.select([slot.id]);
      return;
    }
    const result = await assetFromBase64(item.logo.dataBase64, item.logo.mediaType, item.label);
    placeImages([result], at);
  };

  const startTrayDrag = (item: TrayItem) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (readOnly || event.button !== 0) return;
    const [x0, y0] = [event.clientX, event.clientY];
    let moved = false;
    const move = (e: PointerEvent) => {
      if (!moved && Math.hypot(e.clientX - x0, e.clientY - y0) < DRAG_START_PX) return;
      moved = true;
      setGhost({ url: item.url, x: e.clientX, y: e.clientY });
      setHint(canvas.current?.pageAt(e.clientX, e.clientY) ?? null);
    };
    const up = (e: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setGhost(null);
      setHint(null);
      const at = moved ? canvas.current?.pageAt(e.clientX, e.clientY) : null;
      if (at) void placeTrayItem(item, at);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const tray: TrayItem[] = [
    ...(profile?.logo ? [{ key: "company-en", label: t("designer.tray.logoEn"), url: dataUrl(profile.logo), kind: "company" as const, slot: "logoEnglish" as const, logo: profile.logo }] : []),
    ...(profile?.logoMr ? [{ key: "company-mr", label: t("designer.tray.logoMr"), url: dataUrl(profile.logoMr), kind: "company" as const, slot: "logoMarathi" as const, logo: profile.logoMr }] : []),
    ...library,
    ...Object.values(state.assets)
      .filter((a) => !a.stored && !library.some((l) => l.key === a.sha256))
      .map((a) => ({ key: a.sha256, label: a.name ?? a.sha256.slice(0, 8), url: dataUrl(a), kind: "asset" as const, sha256: a.sha256 })),
  ];

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const result = await designer.save(type, layout, state.design, Object.values(state.assets));
      editor.markSaved(result.design);
      setStored(true);
      const adjusted = result.warnings.some((w) => w.code.endsWith("_clamped"));
      setMessage({ kind: "info", text: adjusted ? t("designer.savedAdjusted") : t("designer.saved") });
    } catch (cause) {
      logger.error("Could not save the document design", { cause: String(cause) });
      const refused = cause instanceof AppError && cause.code === "DESIGN_REFUSED";
      const detail = refused ? cause.detail : hostMessage(cause).includes("design.refused") ? hostMessage(cause) : null;
      setMessage({ kind: "error", text: detail ? `${t("errors.designRefused")} (${detail.replace(/^.*design\.refused:\s*/, "")})` : t("designer.saveFailed") });
    } finally {
      setSaving(false);
    }
  };

  const selected = state.design.firstPage.elements.filter((e) => state.selection.includes(e.id));
  const single = selected.length === 1 ? selected[0] : undefined;
  const singleAsset = single ? assetOf(single) : null;
  const croppable = single && singleAsset && !single.locked ? state.assets[singleAsset] : undefined;
  const cropSource = croppable && croppable.mediaType !== "image/svg+xml" ? { mediaType: croppable.mediaType, dataBase64: croppable.dataBase64 } : null;
  const addAt = (kind: "text" | "rectangle" | "line") => {
    const at = canvas.current?.centre() ?? { x: 105, y: 148 };
    editor.add(kind, at, t(`designer.names.${kind}`), kind === "text" ? t("designer.newText") : undefined);
    canvas.current?.focus();
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col text-zinc-600">
          {t("designer.documentType")}
          <select className="h-8 rounded border border-zinc-300 bg-white px-2 text-zinc-900" value={type} onChange={(e) => { onChoose(e.target.value as DesignDocumentType, layout); }}>
            {TYPES.map((v) => (
              <option key={v} value={v}>
                {t(`designer.types.${v}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-zinc-600">
          {t("designer.layout")}
          <select className="h-8 rounded border border-zinc-300 bg-white px-2 text-zinc-900" value={layout} onChange={(e) => { onChoose(type, e.target.value as DesignLayout); }}>
            {LAYOUTS.map((v) => (
              <option key={v} value={v}>
                {t(`designer.layouts.${v}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-zinc-600">
          {t("designer.templates.label")}
          <select
            aria-label={t("designer.templates.label")}
            className="h-8 rounded border border-zinc-300 bg-white px-2 text-zinc-900"
            value=""
            disabled={readOnly}
            onChange={(event) => {
              const id = event.target.value;
              event.target.value = "";
              if (BUILT_IN_TEMPLATES.includes(id as (typeof BUILT_IN_TEMPLATES)[number])) editor.replaceDesign(builtInTemplate(id as (typeof BUILT_IN_TEMPLATES)[number]));
              else if (id) {
                void designer.loadTemplate(id).then(
                  (design) => {
                    editor.replaceDesign(design);
                  },
                  () => {
                    setMessage({ kind: "error", text: t("designer.loadFailed") });
                  },
                );
              }
            }}
          >
            <option value="">{t("designer.templates.choose")}</option>
            {BUILT_IN_TEMPLATES.map((id) => (
              <option key={id} value={id}>
                {t(`designer.templates.${id}`)}
              </option>
            ))}
            {templates.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        {!readOnly && (
          <>
            <Button
              variant="ghost"
              onClick={() => {
                editor.replaceDesign(CLASSIC_DESIGN);
              }}
            >
              {t("designer.templates.reset")}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                const name = window.prompt(t("designer.templates.namePrompt"));
                if (!name?.trim()) return;
                void designer.saveTemplate(name, state.design).then(
                  () => {
                    setMessage({ kind: "info", text: t("designer.saved") });
                  },
                  () => {
                    setMessage({ kind: "error", text: t("designer.saveFailed") });
                  },
                );
              }}
            >
              {t("designer.templates.save")}
            </Button>
          </>
        )}
        <Button
          variant="ghost"
          aria-pressed={samples}
          onClick={() => {
            setSamples((on) => !on);
          }}
        >
          {t("designer.templates.samples")}
        </Button>
        <div className="ml-auto flex items-center gap-2">
          {state.dirty && <span className="text-amber-700">{t("designer.unsaved")}</span>}
          {!readOnly && (
            <>
              <Button disabled={!state.dirty || saving} onClick={onReload}>
                {t("designer.discard")}
              </Button>
              <Button variant="primary" disabled={!state.dirty || saving} onClick={() => void save()}>
                {saving ? t("designer.saving") : t("designer.save")}
              </Button>
            </>
          )}
        </div>
      </div>

      {readOnly && <p className="rounded border border-zinc-200 bg-zinc-50 px-3 py-2 text-zinc-700">{t("designer.readOnly")}</p>}
      {!stored && <p className="rounded border border-zinc-200 bg-white px-3 py-2 text-zinc-600">{t("designer.notSaved")}</p>}
      {loaded.refused && (
        <p role="alert" className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900">
          {t("designer.refusedStored")} ({loaded.refused.map((r) => r.code).join(", ")})
        </p>
      )}

      <div role="toolbar" aria-label={t("designer.toolbar.label")} className="flex flex-wrap items-center gap-1 rounded border border-zinc-200 bg-white p-1">
        {!readOnly && (
          <>
            <Button variant="ghost" disabled={!state.canUndo} onClick={() => { editor.undo(); }}>
              {t("designer.toolbar.undo")}
            </Button>
            <Button variant="ghost" disabled={!state.canRedo} onClick={() => { editor.redo(); }}>
              {t("designer.toolbar.redo")}
            </Button>
            <span className="mx-1 h-5 w-px bg-zinc-200" />
          </>
        )}
        <Button variant="ghost" aria-label={t("designer.toolbar.zoomOut")} onClick={() => canvas.current?.zoomTo(nextZoom(zoom, -1))}>
          −
        </Button>
        <span className="w-24 text-center tabular-nums" aria-live="polite">
          {t("designer.toolbar.zoomLevel", { percent: Math.round(zoom * 100) })}
        </span>
        <Button variant="ghost" aria-label={t("designer.toolbar.zoomIn")} onClick={() => canvas.current?.zoomTo(nextZoom(zoom, 1))}>
          +
        </Button>
        <Button variant="ghost" onClick={() => canvas.current?.fit()}>
          {t("designer.toolbar.fit")}
        </Button>
        <Button variant="ghost" onClick={() => canvas.current?.zoomTo(1)}>
          {t("designer.toolbar.actualSize")}
        </Button>
        <label className="ml-1 flex items-center gap-1">
          <input type="checkbox" checked={grid} onChange={(e) => { setGrid(e.target.checked); }} />
          {t("designer.toolbar.grid")}
        </label>
        <label className="ml-2 flex items-center gap-1">
          <input type="checkbox" checked={snapping} onChange={(e) => { setSnapping(e.target.checked); }} />
          {t("designer.toolbar.snapping")}
        </label>
        {!readOnly && (
          <>
            <span className="mx-1 h-5 w-px bg-zinc-200" />
            <span className="text-zinc-500">{t("designer.toolbar.add")}</span>
            <Button variant="ghost" onClick={() => { addAt("text"); }}>
              {t("designer.toolbar.addText")}
            </Button>
            <Button variant="ghost" onClick={() => { addAt("rectangle"); }}>
              {t("designer.toolbar.addRectangle")}
            </Button>
            <Button variant="ghost" onClick={() => { addAt("line"); }}>
              {t("designer.toolbar.addLine")}
            </Button>
            <Button variant="ghost" onClick={() => fileInput.current?.click()}>
              {t("designer.toolbar.addImage")}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              multiple
              hidden
              data-testid="designer-file-input"
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                void onFiles(files, null);
              }}
            />
            <span className="mx-1 h-5 w-px bg-zinc-200" />
            <Button variant="ghost" disabled={selected.length === 0} onClick={() => { editor.copy(); }}>
              {t("designer.toolbar.copy")}
            </Button>
            <Button variant="ghost" disabled={!editor.hasClipboard()} onClick={() => { editor.paste(); }}>
              {t("designer.toolbar.paste")}
            </Button>
            <Button variant="ghost" disabled={selected.length === 0} onClick={() => { editor.duplicate(); }}>
              {t("designer.toolbar.duplicate")}
            </Button>
            <Button variant="ghost" disabled={selected.length === 0} onClick={() => { reportRefused(editor.deleteSelection().refused); }}>
              {t("designer.toolbar.remove")}
            </Button>
            <span className="mx-1 h-5 w-px bg-zinc-200" />
            <label className="flex items-center gap-1">
              {t("designer.toolbar.dropMode")}
              <select className="h-7 rounded border border-zinc-300 bg-white px-1" value={dropMode} onChange={(e) => { setDropMode(e.target.value as ImageMode); }}>
                {MODES.map((m) => (
                  <option key={m} value={m}>
                    {t(`designer.modes.${m}`)}
                  </option>
                ))}
              </select>
            </label>
            {single?.type === "image" && !single.locked && (
              <label className="ml-2 flex items-center gap-1">
                {t("designer.toolbar.imageFit")}
                <select className="h-7 rounded border border-zinc-300 bg-white px-1" value={imageFitOf(single)} onChange={(e) => { editor.setImageFit(single.id, e.target.value as ImageMode); }}>
                  {MODES.map((m) => (
                    <option key={m} value={m}>
                      {t(`designer.modes.${m}`)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {cropSource && single && (
              <Button variant="ghost" onClick={() => { setCropping(single.id); }}>
                {t("designer.toolbar.crop")}
              </Button>
            )}
            {cropSource && single && croppable && (
              <Button
                variant="ghost"
                onClick={() => {
                  const image = new Image();
                  image.src = dataUrl(croppable);
                  void image.decode().then(
                    () => {
                      const board = document.createElement("canvas");
                      board.width = image.naturalWidth;
                      board.height = image.naturalHeight;
                      const ctx = board.getContext("2d");
                      if (!ctx || image.naturalWidth === 0) {
                        setMessage({ kind: "error", text: t("designer.cutout.failed") });
                        return;
                      }
                      ctx.drawImage(image, 0, 0);
                      const pixels = ctx.getImageData(0, 0, board.width, board.height);
                      const raster = { width: board.width, height: board.height, data: pixels.data };
                      if (!isFlatGraphic(raster)) {
                        setMessage({ kind: "error", text: t("designer.cutout.photo") });
                        return;
                      }
                      const cut = removeFlatBackground(raster, { tolerance: 0.08, enclosed: false });
                      ctx.putImageData(new ImageData(new Uint8ClampedArray(cut.data), cut.width, cut.height), 0, 0);
                      const base64 = board.toDataURL("image/png").split(",")[1] ?? "";
                      void assetFromBase64(base64, "image/png", croppable.name ?? "cutout.png").then((result) => {
                        if (!result.ok) {
                          setMessage({ kind: "error", text: problemText(result) });
                          return;
                        }
                        editor.addAsset({ ...result.asset, sourceSha256: croppable.sha256 });
                        editor.setAsset(single.id, result.asset.sha256);
                        setMessage(null);
                      });
                    },
                    () => {
                      setMessage({ kind: "error", text: t("designer.cutout.failed") });
                    },
                  );
                }}
              >
                {t("designer.cutout.remove")}
              </Button>
            )}
            {single && isLogoSlot(single) && singleAsset && !single.locked && (
              <Button variant="ghost" onClick={() => { editor.setAsset(single.id, null); }}>
                {t("designer.toolbar.companyLogo")}
              </Button>
            )}
          </>
        )}
        <span className="ml-auto pr-2 text-zinc-500">{state.selection.length > 0 && t("designer.canvas.selected", { count: state.selection.length })}</span>
      </div>

      {message && (
        <p role={message.kind === "error" ? "alert" : "status"} className={message.kind === "error" ? "text-red-700" : "text-brand-700"}>
          {message.text}
        </p>
      )}

      {cropping && cropSource && (
        <LogoCropDialog
          title={t("designer.toolbar.crop")}
          source={cropSource}
          initial={null}
          cropper={canvasCropper}
          onCancel={() => { setCropping(null); }}
          onApply={(logo) => {
            const id = cropping;
            setCropping(null);
            if (logo === cropSource) return;
            void assetFromBase64(logo.dataBase64, logo.mediaType, t("designer.names.image")).then((result) => {
              if (!result.ok) {
                setMessage({ kind: "error", text: problemText(result) });
                return;
              }
              editor.addAsset(result.asset);
              editor.setAsset(id, result.asset.sha256);
            });
          }}
        />
      )}

      {samples && (
        <div className="grid grid-cols-2 gap-2">
          {BUILT_IN_TEMPLATES.map((id) => {
            const sample = builtInTemplate(id);
            return (
              <section key={id} aria-label={t(`designer.templates.${id}`)} className="h-52 overflow-hidden rounded border border-zinc-200 bg-zinc-100">
                <h3 className="px-2 py-1 text-sm font-semibold">{t(`designer.templates.${id}`)}</h3>
                <div className="relative bg-white" style={{ width: 210, height: 297, transform: "scale(0.28)", transformOrigin: "top left" }}>
                  {sample.firstPage.elements.filter((element) => !element.hidden).slice(0, 8).map((element) => (
                    <ElementView key={element.id} element={element} scale={1} brand={sample.brand} company={company} assetUrl={() => null} dropTarget={false} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <div className="flex gap-3" style={{ height: "max(520px, calc(100vh - 300px))" }}>
        <aside aria-label={t("designer.panels.library")} className="flex w-56 shrink-0 flex-col gap-3 overflow-y-auto rounded border border-zinc-200 bg-white p-2">
          <LibraryColumn editor={editor} state={state} readOnly={readOnly} />
        <aside aria-label={t("designer.tray.title")} className="flex flex-col gap-2">
          <h3 className="font-semibold text-zinc-900">{t("designer.tray.title")}</h3>
          {!readOnly && <p className="text-xs text-zinc-500">{t("designer.tray.hint")}</p>}
          {tray.length === 0 && <p className="text-xs text-zinc-500">{t("designer.tray.empty")}</p>}
          <ul className="grid grid-cols-2 gap-2">
            {tray.map((item) => (
              <li key={item.key}>
                <button
                  type="button"
                  title={item.label}
                  aria-label={item.label}
                  disabled={readOnly}
                  onPointerDown={startTrayDrag(item)}
                  className="flex h-16 w-full cursor-grab items-center justify-center rounded border border-zinc-200 bg-[repeating-conic-gradient(#f4f4f5_0_25%,#fff_0_50%)] bg-[length:12px_12px] p-1 disabled:cursor-default"
                >
                  <img src={item.url} alt="" draggable={false} className="pointer-events-none max-h-full max-w-full object-contain" />
                </button>
              </li>
            ))}
          </ul>
        </aside>
        </aside>
        <div className="min-w-0 flex-1">
          <DesignCanvas
            ref={canvas}
            editor={editor}
            state={state}
            zoom={zoom}
            onZoom={setZoom}
            grid={grid}
            snapping={snapping}
            company={company}
            dropHint={hint}
            onFiles={(files, at) => void onFiles(files, at)}
            onRefused={reportRefused}
          />
        </div>
        <aside aria-label={t("designer.panels.inspector")} className="w-56 shrink-0 overflow-y-auto rounded border border-zinc-200 bg-white p-2">
          <InspectorColumn editor={editor} state={state} readOnly={readOnly} onRefused={reportRefused} />
        </aside>
      </div>
      <p className="text-xs text-zinc-500">{t("designer.canvas.shortcuts")}</p>
      {ghost && <img src={ghost.url} alt="" aria-hidden className="pointer-events-none fixed z-50 max-h-16 max-w-24 opacity-70" style={{ left: ghost.x + 8, top: ghost.y + 8 }} />}
    </div>
  );
}
