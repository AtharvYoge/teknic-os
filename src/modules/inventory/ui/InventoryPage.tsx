import { useEffect, useRef, useState, type ReactNode, type SubmitEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, NavLink, Route, Routes, useNavigate, useParams } from "react-router";
import { useServices } from "@/app/app-context";
import { useIsOwner } from "@/app/session-context";
import { useFormat } from "@/app/use-format";
import { PageHeader } from "@/components/ui/PageHeader";
import { toAppError, type AppError } from "@/core/errors";
import { createUlid } from "@/core/ids";
import { parseRupeesToPaise } from "@/core/money/parse";
import { parseQuantityMilli } from "@/core/money/quantity";
import type { InventoryService } from "../application/inventory-service";

type Item = Awaited<ReturnType<InventoryService["getItem"]>>;
type Category = Awaited<ReturnType<InventoryService["listCategories"]>>[number];
type Unit = Awaited<ReturnType<InventoryService["listUnits"]>>[number];

const field = "h-8 w-full rounded border border-zinc-300 bg-white px-2 outline-none";
const button = "inline-flex h-8 items-center rounded bg-brand-600 px-3 text-[13px] font-medium text-white hover:bg-brand-700 disabled:opacity-50";
const quiet = "inline-flex h-8 items-center rounded border border-zinc-300 bg-white px-3 text-[13px] hover:bg-zinc-50 disabled:opacity-50";

function Notice({ error }: { error: AppError | null }) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <p role="alert" className="mb-3 text-red-700">
      {t(error.messageKey, error.params)}
    </p>
  );
}

function useActionKey() {
  const key = useRef(createUlid());
  return {
    current: () => key.current,
    rotate: () => {
      key.current = createUlid();
    },
  };
}

function textField(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

function qtyOrZero(text: string): number {
  const trimmed = text.trim();
  return trimmed === "" ? 0 : parseQuantityMilli(trimmed);
}

const TABS = [
  ["", "overview", true],
  ["items", "items", false],
  ["boms", "boms", false],
  ["manufacturing", "manufacturing", false],
  ["purchasing", "purchasing", false],
  ["suppliers", "suppliers", false],
  ["movements", "movements", false],
  ["reports", "reports", false],
] as const;

export function InventoryPage() {
  const { t } = useTranslation();
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title={t("inventory.title")} subtitle={t("inventory.subtitle")} />
      <nav aria-label={t("inventory.title")} className="mb-4 flex gap-1 overflow-x-auto border-b border-zinc-200">
        {TABS.map(([path, key, end]) => (
          <NavLink
            key={key}
            to={path === "" ? "/inventory" : `/inventory/${path}`}
            end={end}
            className={({ isActive }) =>
              `shrink-0 border-b-2 px-3 py-2 text-[13px] ${isActive ? "border-brand-600 font-medium text-zinc-900" : "border-transparent text-zinc-500 hover:text-zinc-800"}`
            }
          >
            {t(`inventory.tabs.${key}`)}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route index element={<OverviewScreen />} />
        <Route path="items" element={<ItemsScreen />} />
        <Route path="items/new" element={<ItemCreateScreen />} />
        <Route path="items/:itemId" element={<ItemScreen />} />
        <Route path="boms" element={<BomScreen />} />
        <Route path="manufacturing" element={<ManufacturingList />} />
        <Route path="manufacturing/:orderId" element={<OrderScreen />} />
        <Route path="purchasing" element={<PurchasingList />} />
        <Route path="purchasing/:poId" element={<PurchaseScreen />} />
        <Route path="suppliers" element={<SuppliersScreen />} />
        <Route path="movements" element={<MovementsScreen />} />
        <Route path="reports" element={<ReportsScreen />} />
      </Routes>
    </div>
  );
}

function OverviewScreen() {
  const { t } = useTranslation();
  const format = useFormat();
  const { inventory } = useServices();
  const [error, setError] = useState<AppError | null>(null);
  const [data, setData] = useState<Awaited<ReturnType<InventoryService["overview"]>> | null>(null);
  const [alerts, setAlerts] = useState<Awaited<ReturnType<InventoryService["alerts"]>> | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all([inventory.overview(), inventory.alerts()]).then(
      ([overview, rows]) => {
        if (!live) return;
        setData(overview);
        setAlerts(rows);
      },
      (cause: unknown) => {
        if (live) setError(toAppError(cause));
      },
    );
    return () => {
      live = false;
    };
  }, [inventory]);
  const cards: [string, string][] = data
    ? [
        [t("inventory.metrics.active"), String(data.activeItems)],
        [t("inventory.metrics.raw"), String(data.rawMaterials)],
        [t("inventory.metrics.components"), String(data.components)],
        [t("inventory.metrics.finished"), format.quantity(data.finishedOnHandMilli)],
        [t("inventory.metrics.low"), String(data.lowStock)],
        [t("inventory.metrics.out"), String(data.outOfStock)],
        [t("inventory.metrics.shortage"), String(data.manufacturingShortages)],
        [t("inventory.metrics.openMo"), String(data.openManufacturingOrders)],
        [t("inventory.metrics.openPo"), String(data.openPurchaseOrders)],
        [t("inventory.metrics.overdue"), String(data.overduePurchaseOrders)],
        [t("inventory.metrics.value"), data.onHandValuePaise === null ? "—" : format.money(data.onHandValuePaise)],
      ]
    : [];
  return (
    <div>
      <Notice error={error} />
      <p className="mb-4 max-w-3xl text-[13px] text-zinc-600">{t("inventory.definitions")}</p>
      <p className="mb-4 text-[12px] text-zinc-500">{t("inventory.valueNote")}</p>
      {data === null ? (
        <p className="text-zinc-500">{t("common.loading")}</p>
      ) : (
        <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {cards.map(([label, value]) => (
            <div key={label} className="rounded-md border border-zinc-200 bg-white px-3 py-3">
              <div className="text-[12px] text-zinc-500">{label}</div>
              <div className="mt-1 text-lg font-semibold text-zinc-900">{value}</div>
            </div>
          ))}
        </div>
      )}
      <h2 className="mb-2 text-[15px] font-semibold">{t("inventory.alertsTitle")}</h2>
      <AlertList alerts={alerts} />
    </div>
  );
}

function AlertList({ alerts }: { alerts: Awaited<ReturnType<InventoryService["alerts"]>> | null }) {
  const { t } = useTranslation();
  if (alerts === null) return <p className="text-zinc-500">{t("common.loading")}</p>;
  if (alerts.length === 0) return <p className="text-zinc-500">{t("inventory.emptyAlerts")}</p>;
  return (
    <ul className="divide-y divide-zinc-100 rounded-md border border-zinc-200 bg-white">
      {alerts.map((alert) => (
        <li key={alert.key} className="flex items-start justify-between gap-3 px-3 py-2 text-[13px]">
          <div>
            <div className="font-medium text-zinc-900">
              <span className="mr-2 rounded border border-zinc-300 px-1.5 py-0.5 text-[11px] uppercase">{alert.severity}</span>
              {alert.sku ? `${alert.sku} · ` : ""}
              {alert.name}
              {alert.acknowledged ? " · ack" : ""}
            </div>
            <p className="text-zinc-600">{alert.detail}</p>
          </div>
          {alert.itemId && (
            <Link to={`/inventory/items/${alert.itemId}`} className="shrink-0 text-brand-700 hover:underline">
              {t("inventory.columns.sku")}
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}

function ItemsScreen() {
  const { t } = useTranslation();
  const format = useFormat();
  const { inventory } = useServices();
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<Item[] | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  useEffect(() => {
    let live = true;
    void inventory.listItems({ search: query, limit: 100 }).then(
      (found) => {
        if (live) setRows([...found]);
      },
      (cause: unknown) => {
        if (live) setError(toAppError(cause));
      },
    );
    return () => {
      live = false;
    };
  }, [inventory, query]);
  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <input className={`${field} max-w-md`} value={query} onChange={(event) => { setQuery(event.target.value); }} aria-label={t("inventory.search")} placeholder={t("inventory.search")} />
        <Link to="/inventory/items/new" className={button}>{t("inventory.addItem")}</Link>
      </div>
      <Notice error={error} />
      {rows === null ? (
        <p className="text-zinc-500">{t("common.loading")}</p>
      ) : rows.length === 0 ? (
        <p className="text-zinc-500">{t("inventory.emptyItems")}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-zinc-200 bg-white">
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-zinc-200 text-zinc-500">
              <tr>
                {[t("inventory.columns.sku"), t("inventory.columns.name"), t("inventory.columns.category"), t("inventory.onHand"), t("inventory.reserved"), t("inventory.available"), t("inventory.incoming"), t("inventory.reorderPoint"), t("inventory.columns.unit"), t("inventory.columns.supplier"), t("inventory.columns.status")].map((heading) => (
                  <th key={heading} className="px-3 py-2 font-medium">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.id} className="border-t border-zinc-100">
                  <td className="px-3 py-2 font-medium">
                    <Link to={`/inventory/items/${item.id}`} className="hover:text-brand-700">{item.sku}</Link>
                  </td>
                  <td className="px-3 py-2">{item.name}</td>
                  <td className="px-3 py-2">{item.categoryName}</td>
                  <td className="px-3 py-2">{format.quantity(item.onHandMilli)}</td>
                  <td className="px-3 py-2">{format.quantity(item.reservedMilli)}</td>
                  <td className="px-3 py-2">{format.quantity(item.availableMilli)}</td>
                  <td className="px-3 py-2">{format.quantity(item.incomingMilli)}</td>
                  <td className="px-3 py-2">{format.quantity(item.reorderPointMilli)}</td>
                  <td className="px-3 py-2">{item.unitCode}</td>
                  <td className="px-3 py-2">{item.supplierName ?? t("inventory.noSupplier")}</td>
                  <td className="px-3 py-2">{item.isActive ? t("inventory.status.active") : t("inventory.status.inactive")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ItemCreateScreen() {
  const { t } = useTranslation();
  const { inventory } = useServices();
  const navigate = useNavigate();
  const [categories, setCategories] = useState<Category[]>([]);
  const [units, setUnits] = useState<Unit[]>([]);
  const [error, setError] = useState<AppError | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useActionKey();
  useEffect(() => {
    void Promise.all([inventory.listCategories(), inventory.listUnits()]).then(([nextCategories, nextUnits]) => {
      setCategories([...nextCategories]);
      setUnits([...nextUnits]);
    }, (cause: unknown) => { setError(toAppError(cause)); });
  }, [inventory]);
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const openingQty = qtyOrZero(textField(form, "opening") || "");
      const created = await inventory.createItem(
        {
          sku: textField(form, "sku") || "" || null,
          name: textField(form, "name") || "",
          description: null,
          categoryId: textField(form, "category") || "",
          subcategory: null,
          unitId: textField(form, "unit") || "",
          manufacturer: null,
          manufacturerPartNumber: null,
          modelNumber: null,
          specification: textField(form, "specification") || "" || null,
          brand: null,
          barcode: null,
          hsnSac: null,
          notes: textField(form, "notes") || "" || null,
          isActive: true,
          trackStock: true,
          allowNegative: false,
          isManufactured: textField(form, "manufactured") === "on",
          preferredSupplierId: null,
          estimatedCostPaise: null,
          gstRateBp: 1800,
          leadTimeDays: null,
          moqMilli: 0,
          orderMultipleMilli: 0,
          minStockMilli: 0,
          reorderPointMilli: qtyOrZero(textField(form, "reorder") || ""),
          targetStockMilli: qtyOrZero(textField(form, "target") || ""),
          reorderQtyMilli: 0,
          locationId: null,
          bin: null,
          productId: null,
          purchaseUnitId: null,
          purchaseFactorMilli: 1000,
        },
        openingQty > 0
          ? {
              quantityMilli: openingQty,
              unitCostPaise: parseRupeesToPaise(textField(form, "cost") || "0"),
              note: textField(form, "openingNote") || "",
              idempotencyKey: key.current(),
            }
          : null,
      );
      key.rotate();
      void navigate(`/inventory/items/${created.id}`);
    } catch (cause) {
      setError(toAppError(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="grid max-w-xl gap-3">
      <Notice error={error} />
      <Label text={t("inventory.fields.name")}><input name="name" required className={field} /></Label>
      <Label text={t("inventory.fields.sku")}><input name="sku" className={field} /></Label>
      <Label text={t("inventory.fields.category")}>
        <select name="category" required className={field} defaultValue="">
          <option value="" disabled>{t("inventory.fields.category")}</option>
          {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
        </select>
      </Label>
      <Label text={t("inventory.fields.unit")}>
        <select name="unit" required className={field} defaultValue="">
          <option value="" disabled>{t("inventory.fields.unit")}</option>
          {units.map((unit) => <option key={unit.id} value={unit.id}>{unit.code} · {unit.name}</option>)}
        </select>
      </Label>
      <Label text={t("inventory.fields.openingQty")}><input name="opening" className={field} inputMode="decimal" /></Label>
      <Label text={t("inventory.fields.openingCost")}><input name="cost" className={field} inputMode="decimal" /></Label>
      <Label text={t("inventory.fields.openingNote")}><input name="openingNote" className={field} /></Label>
      <Label text={t("inventory.fields.reorder")}><input name="reorder" className={field} inputMode="decimal" /></Label>
      <Label text={t("inventory.fields.target")}><input name="target" className={field} inputMode="decimal" /></Label>
      <Label text={t("inventory.fields.notes")}><input name="notes" className={field} /></Label>
      <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="manufactured" /> {t("inventory.fields.machine")}</label>
      <button className={button} disabled={busy} type="submit">{t("common.save")}</button>
    </form>
  );
}

function ItemScreen() {
  const { itemId = "" } = useParams();
  const { t } = useTranslation();
  const format = useFormat();
  const owner = useIsOwner();
  const { inventory } = useServices();
  const [item, setItem] = useState<Item | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const key = useActionKey();
  function reload() {
    setTick((value) => value + 1);
  }
  useEffect(() => {
    let live = true;
    void inventory.getItem(itemId).then(
      (next) => { if (live) setItem(next); },
      (cause: unknown) => { if (live) setError(toAppError(cause)); },
    );
    return () => { live = false; };
  }, [inventory, itemId, tick]);
  async function adjust(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!owner) return;
    if (!window.confirm(t("inventory.confirmAdjust"))) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      await inventory.adjust(itemId, "OUT", qtyOrZero(textField(form, "qty") || ""), 0, textField(form, "reason") || "", key.current());
      key.rotate();
      reload();
    } catch (cause) {
      setError(toAppError(cause));
    } finally {
      setBusy(false);
    }
  }
  if (!item) return <p className="text-zinc-500">{error ? null : t("common.loading")}<Notice error={error} /></p>;
  const figures: [string, string][] = [
    [t("inventory.onHand"), format.quantity(item.onHandMilli)],
    [t("inventory.reserved"), format.quantity(item.reservedMilli)],
    [t("inventory.available"), format.quantity(item.availableMilli)],
    [t("inventory.incoming"), format.quantity(item.incomingMilli)],
    [t("inventory.projected"), format.quantity(item.projectedMilli)],
    [t("inventory.reorderPoint"), format.quantity(item.reorderPointMilli)],
  ];
  return (
    <div>
      <Notice error={error} />
      <h2 className="text-lg font-semibold">{item.sku} · {item.name}</h2>
      <p className="mb-3 text-[13px] text-zinc-500">{item.categoryName} · {item.unitCode} · {item.supplierName ?? t("inventory.noSupplier")}</p>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        {figures.map(([label, value]) => (
          <div key={label} className="rounded border border-zinc-200 bg-white px-3 py-2">
            <div className="text-[12px] text-zinc-500">{label}</div>
            <div className="font-semibold">{value} {item.unitCode}</div>
          </div>
        ))}
      </div>
      {item.valuePaise !== null && (
        <p className="mb-4 text-[13px] text-zinc-600">{t("inventory.recordedMaterialCost")}: {format.money(item.valuePaise)}. {t("inventory.valueNote")}</p>
      )}
      {owner ? (
        <form onSubmit={(event) => void adjust(event)} className="mb-4 flex flex-wrap items-end gap-2">
          <Label text={t("inventory.fields.quantity")}><input name="qty" required className={field} /></Label>
          <Label text={t("inventory.fields.reason")}><input name="reason" required className={field} /></Label>
          <button className={quiet} disabled={busy} type="submit">{t("inventory.actions.adjustOut")}</button>
        </form>
      ) : (
        <p className="mb-4 text-[13px] text-zinc-500">{t("inventory.ownerOnly")}</p>
      )}
    </div>
  );
}

function BomScreen() {
  const { t } = useTranslation();
  const owner = useIsOwner();
  const { inventory } = useServices();
  const [items, setItems] = useState<Item[]>([]);
  const [finishedId, setFinishedId] = useState("");
  const [componentId, setComponentId] = useState("");
  const [lines, setLines] = useState<{ itemId: string; quantityMilli: number; consumeMode: "CONSUME" | "EXPLODE" }[]>([]);
  const [error, setError] = useState<AppError | null>(null);
  const [bomId, setBomId] = useState<string | null>(null);
  const [boms, setBoms] = useState<Awaited<ReturnType<InventoryService["listBoms"]>>>([]);
  useEffect(() => {
    void inventory.listItems({ limit: 200 }).then((rows) => { setItems([...rows]); }, (cause: unknown) => { setError(toAppError(cause)); });
    void inventory.listBoms().then((rows) => { setBoms([...rows]); }, () => undefined);
  }, [inventory]);
  async function save() {
    setError(null);
    try {
      const id = await inventory.saveBom({
        id: bomId,
        finishedItemId: finishedId,
        productId: items.find((item) => item.id === finishedId)?.productId ?? null,
        name: items.find((item) => item.id === finishedId)?.name ?? "BOM",
        description: null,
        lines: lines.map((line) => ({ ...line, wastageBp: 0, groupName: null, notes: null })),
      });
      setBomId(id);
      setBoms([...(await inventory.listBoms())]);
    } catch (cause) {
      setError(toAppError(cause));
    }
  }
  async function approve() {
    if (!bomId || !owner) return;
    try {
      await inventory.approveBom(bomId);
      setBoms([...(await inventory.listBoms())]);
    } catch (cause) {
      setError(toAppError(cause));
    }
  }
  return (
    <div className="grid gap-4">
      <p className="max-w-3xl text-[13px] text-zinc-600">{t("inventory.subassemblyRule")}</p>
      <Notice error={error} />
      <Label text={t("inventory.fields.machine")}>
        <select className={field} value={finishedId} onChange={(event) => { setFinishedId(event.target.value); setBomId(null); }}>
          <option value="">{t("inventory.fields.machine")}</option>
          {items.filter((item) => item.kind === "FINISHED_MACHINE" || item.isManufactured).map((item) => (
            <option key={item.id} value={item.id}>{item.sku} · {item.name}</option>
          ))}
        </select>
      </Label>
      <div className="flex flex-wrap items-end gap-2">
        <Label text={t("inventory.columns.name")}>
          <select className={field} value={componentId} onChange={(event) => { setComponentId(event.target.value); }}>
            <option value="">{t("inventory.actions.addLine")}</option>
            {items.filter((item) => item.id !== finishedId).map((item) => (
              <option key={item.id} value={item.id}>{item.sku} · {item.name}</option>
            ))}
          </select>
        </Label>
        <button
          type="button"
          className={quiet}
          onClick={() => {
            if (!componentId) return;
            setLines((current) => [...current, { itemId: componentId, quantityMilli: 1000, consumeMode: "CONSUME" }]);
          }}
        >
          {t("inventory.actions.addLine")}
        </button>
      </div>
      <ul className="divide-y divide-zinc-100 rounded border border-zinc-200 bg-white">
        {lines.map((line, index) => {
          const component = items.find((item) => item.id === line.itemId);
          return (
            <li key={`${line.itemId}-${index}`} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
              <span className="min-w-40">{component?.sku} · {component?.name}</span>
              <input
                className={`${field} max-w-28`}
                aria-label={t("inventory.fields.quantity")}
                defaultValue="1"
                onChange={(event) => {
                  const quantityMilli = qtyOrZero(event.target.value);
                  setLines((current) => current.map((entry, entryIndex) => entryIndex === index ? { ...entry, quantityMilli } : entry));
                }}
              />
              <select
                className={field}
                value={line.consumeMode}
                aria-label={t("inventory.subassemblyRule")}
                onChange={(event) => {
                  const consumeMode = event.target.value === "EXPLODE" ? "EXPLODE" : "CONSUME";
                  setLines((current) => current.map((entry, entryIndex) => entryIndex === index ? { ...entry, consumeMode } : entry));
                }}
              >
                <option value="CONSUME">Consume</option>
                <option value="EXPLODE">Explode</option>
              </select>
            </li>
          );
        })}
      </ul>
      <div className="flex gap-2">
        <button type="button" className={button} disabled={!finishedId || lines.length === 0} onClick={() => void save()}>{t("inventory.actions.saveBom")}</button>
        {owner && <button type="button" className={quiet} disabled={!bomId} onClick={() => void approve()}>{t("inventory.actions.approveBom")}</button>}
      </div>
      {boms.length === 0 ? <p className="text-zinc-500">{t("inventory.emptyBoms")}</p> : (
        <ul className="text-[13px]">
          {boms.map((bom) => <li key={bom.id}>{bom.sku} · {bom.name} · v{bom.revision_no} · {bom.status}</li>)}
        </ul>
      )}
    </div>
  );
}

function ManufacturingList() {
  const { t } = useTranslation();
  const { inventory } = useServices();
  const navigate = useNavigate();
  const [items, setItems] = useState<Item[]>([]);
  const [orders, setOrders] = useState<Awaited<ReturnType<InventoryService["listManufacturingOrders"]>>>([]);
  const [error, setError] = useState<AppError | null>(null);
  useEffect(() => {
    void inventory.listItems({ kind: "FINISHED_MACHINE", limit: 200 }).then((rows) => { setItems([...rows]); }, (cause: unknown) => { setError(toAppError(cause)); });
    void inventory.listManufacturingOrders().then((rows) => { setOrders([...rows]); }, () => undefined);
  }, [inventory]);
  async function create(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const id = await inventory.createManufacturingOrder({
        finishedItemId: textField(form, "item") || "",
        quantityMilli: qtyOrZero(textField(form, "qty") || ""),
        plannedStart: null,
        expectedCompletion: null,
        priority: "NORMAL",
        customerId: null,
        documentId: null,
        notes: null,
      });
      void navigate(`/inventory/manufacturing/${id}`);
    } catch (cause) {
      setError(toAppError(cause));
    }
  }
  return (
    <div>
      <Notice error={error} />
      <form onSubmit={(event) => void create(event)} className="mb-4 flex flex-wrap items-end gap-2">
        <Label text={t("inventory.fields.machine")}>
          <select name="item" required className={field}>
            <option value="">{t("inventory.fields.machine")}</option>
            {items.map((item) => <option key={item.id} value={item.id}>{item.sku} · {item.name}</option>)}
          </select>
        </Label>
        <Label text={t("inventory.fields.quantity")}><input name="qty" required className={field} defaultValue="1" /></Label>
        <button className={button} type="submit">{t("inventory.actions.createOrder")}</button>
      </form>
      {orders.length === 0 ? <p className="text-zinc-500">{t("inventory.emptyOrders")}</p> : (
        <ul className="divide-y divide-zinc-100 rounded border border-zinc-200 bg-white text-[13px]">
          {orders.map((order) => (
            <li key={order.id}>
              <Link className="block px-3 py-2 hover:bg-zinc-50" to={`/inventory/manufacturing/${order.id}`}>
                {order.order_number} · {order.sku} · {order.status}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function OrderScreen() {
  const { orderId = "" } = useParams();
  const { t } = useTranslation();
  const format = useFormat();
  const owner = useIsOwner();
  const { inventory } = useServices();
  const [order, setOrder] = useState<Awaited<ReturnType<InventoryService["getManufacturingOrder"]>> | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const key = useActionKey();
  const [tick, setTick] = useState(0);
  function reload() {
    setTick((value) => value + 1);
  }
  useEffect(() => {
    let live = true;
    void inventory.getManufacturingOrder(orderId).then(
      (next) => { if (live) setOrder(next); },
      (cause: unknown) => { if (live) setError(toAppError(cause)); },
    );
    return () => { live = false; };
  }, [inventory, orderId, tick]);
  async function run(action: () => Promise<unknown>, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setError(null);
    try {
      await action();
      key.rotate();
      reload();
    } catch (cause) {
      setError(toAppError(cause));
    }
  }
  if (!order) return <p className="text-zinc-500">{t("common.loading")}</p>;
  return (
    <div>
      <Notice error={error} />
      <h2 className="mb-1 text-lg font-semibold">{order.orderNumber} · {order.name}</h2>
      <p className="mb-3 text-[13px] text-zinc-500">{order.status} · {format.quantity(order.completedMilli)} / {format.quantity(order.quantityMilli)}</p>
      <p className="mb-3 text-[12px] text-zinc-500">{t("inventory.sharedAvailable")}</p>
      {order.lines.length === 0 ? <p className="mb-3 text-zinc-500">{t("inventory.emptyBoms")}</p> : (
        <table className="mb-4 w-full text-left text-[13px]">
          <thead className="text-zinc-500">
            <tr>
              <th className="py-1">{t("inventory.columns.name")}</th>
              <th>{t("inventory.fields.quantity")}</th>
              <th>{t("inventory.available")}</th>
              <th>{t("inventory.shortage")}</th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map((line) => (
              <tr key={line.itemId} className="border-t border-zinc-100">
                <td className="py-1">{line.sku} · {line.name}</td>
                <td>{format.quantity(line.requiredMilli)}</td>
                <td>{format.quantity(line.availableMilli)}</td>
                <td>{format.quantity(line.shortageMilli)}{line.shortageMilli > 0 ? ` · ${t("inventory.partial")}` : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {owner && (order.status === "DRAFT" || order.status === "PLANNED") && (
        <button type="button" className={button} onClick={() => void run(() => inventory.releaseManufacturingOrder(orderId, key.current(), false), t("inventory.confirmRelease"))}>
          {t("inventory.actions.release")}
        </button>
      )}
      {(order.status === "RELEASED" || order.status === "IN_PROGRESS") && (
        <div className="mt-4 grid gap-3">
          <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            void run(() => inventory.issueMaterial(orderId, textField(form, "item"), qtyOrZero(textField(form, "qty")), textField(form, "reason") || null, key.current()));
          }}>
            <Label text={t("inventory.columns.name")}>
              <select name="item" className={field} required>
                {order.lines.map((line) => <option key={line.itemId} value={line.itemId}>{line.sku}</option>)}
              </select>
            </Label>
            <Label text={t("inventory.fields.quantity")}><input name="qty" className={field} required /></Label>
            <Label text={t("inventory.fields.reason")}><input name="reason" className={field} /></Label>
            <button className={quiet} type="submit">{t("inventory.actions.issue")}</button>
          </form>
          {owner && (
            <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              void run(() => inventory.completeManufacturing(orderId, qtyOrZero(textField(form, "qty")), textField(form, "serial") || null, null, key.current()), t("inventory.confirmComplete"));
            }}>
              <Label text={t("inventory.fields.quantity")}><input name="qty" className={field} required defaultValue="1" /></Label>
              <Label text="Serial"><input name="serial" className={field} /></Label>
              <button className={button} type="submit">{t("inventory.actions.complete")}</button>
            </form>
          )}
        </div>
      )}
      {order.netConsumedPaise !== null && <p className="mt-4 text-[13px]">{t("inventory.recordedMaterialCost")}: {format.money(order.netConsumedPaise)}</p>}
    </div>
  );
}

function PurchasingList() {
  const { t } = useTranslation();
  const { inventory } = useServices();
  const navigate = useNavigate();
  const [suppliers, setSuppliers] = useState<Awaited<ReturnType<InventoryService["listSuppliers"]>>>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [orders, setOrders] = useState<Awaited<ReturnType<InventoryService["listPurchaseOrders"]>>>([]);
  const [error, setError] = useState<AppError | null>(null);
  useEffect(() => {
    void inventory.listSuppliers().then((rows) => { setSuppliers([...rows]); }, (cause: unknown) => { setError(toAppError(cause)); });
    void inventory.listItems({ limit: 200 }).then((rows) => { setItems([...rows]); }, () => undefined);
    void inventory.listPurchaseOrders().then((rows) => { setOrders([...rows]); }, () => undefined);
  }, [inventory]);
  async function create(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const id = await inventory.savePurchaseOrder({
        supplierId: textField(form, "supplier"),
        orderDate: new Date().toISOString().slice(0, 10),
        expectedDate: textField(form, "expected") || "" || null,
        notes: null,
        lines: [{
          itemId: textField(form, "item"),
          quantityMilli: qtyOrZero(textField(form, "qty")),
          unitPricePaise: parseRupeesToPaise(textField(form, "price") || "0"),
          gstRateBp: 1800,
          notes: null,
        }],
      });
      void navigate(`/inventory/purchasing/${id}`);
    } catch (cause) {
      setError(toAppError(cause));
    }
  }
  return (
    <div>
      <Notice error={error} />
      <form onSubmit={(event) => void create(event)} className="mb-4 grid max-w-xl gap-2">
        <Label text={t("inventory.fields.supplier")}>
          <select name="supplier" required className={field}>
            <option value="">{t("inventory.fields.supplier")}</option>
            {suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
          </select>
        </Label>
        <Label text={t("inventory.columns.name")}>
          <select name="item" required className={field}>
            {items.map((item) => <option key={item.id} value={item.id}>{item.sku} · {item.name}</option>)}
          </select>
        </Label>
        <Label text={t("inventory.fields.quantity")}><input name="qty" required className={field} defaultValue="1" /></Label>
        <Label text={t("inventory.fields.openingCost")}><input name="price" required className={field} defaultValue="0" /></Label>
        <Label text={t("inventory.metrics.overdue")}><input name="expected" type="date" className={field} /></Label>
        <button className={button} type="submit">{t("inventory.actions.createPo")}</button>
      </form>
      {orders.length === 0 ? <p className="text-zinc-500">{t("inventory.emptyPurchases")}</p> : (
        <ul className="divide-y divide-zinc-100 rounded border border-zinc-200 bg-white text-[13px]">
          {orders.map((order) => (
            <li key={order.id}><Link className="block px-3 py-2 hover:bg-zinc-50" to={`/inventory/purchasing/${order.id}`}>{order.order_number} · {order.supplier_name} · {order.status}</Link></li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PurchaseScreen() {
  const { poId = "" } = useParams();
  const { t } = useTranslation();
  const format = useFormat();
  const owner = useIsOwner();
  const { inventory } = useServices();
  const [order, setOrder] = useState<Awaited<ReturnType<InventoryService["getPurchaseOrder"]>> | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const key = useActionKey();
  const [tick, setTick] = useState(0);
  function reload() {
    setTick((value) => value + 1);
  }
  useEffect(() => {
    let live = true;
    void inventory.getPurchaseOrder(poId).then(
      (next) => { if (live) setOrder(next); },
      (cause: unknown) => { if (live) setError(toAppError(cause)); },
    );
    return () => { live = false; };
  }, [inventory, poId, tick]);
  if (!order) return <p className="text-zinc-500">{t("common.loading")}</p>;
  return (
    <div>
      <Notice error={error} />
      <h2 className="mb-2 text-lg font-semibold">{order.orderNumber} · {order.supplierName} · {order.status}</h2>
      <table className="mb-4 w-full text-left text-[13px]">
        <tbody>
          {order.lines.map((line) => (
            <tr key={line.id} className="border-t border-zinc-100">
              <td className="py-1">{line.sku} · {line.name}</td>
              <td>{format.quantity(line.quantityMilli)}</td>
              <td>{t("inventory.incoming")} {format.quantity(line.outstandingMilli)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {owner && order.status === "DRAFT" && (
        <button type="button" className={button} onClick={() => void inventory.issuePurchaseOrder(poId).then(reload, (cause: unknown) => { setError(toAppError(cause)); })}>{t("inventory.actions.issuePo")}</button>
      )}
      {(order.status === "ISSUED" || order.status === "PARTIALLY_RECEIVED") && (
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const line = order.lines.find((entry) => entry.id === textField(form, "line"));
          if (!line) return;
          void inventory.receivePurchaseOrder(poId, [{ lineId: line.id, quantityMilli: qtyOrZero(textField(form, "qty")), unitCostPaise: null }], key.current(), null)
            .then(() => { key.rotate(); reload(); }, (cause: unknown) => { setError(toAppError(cause)); });
        }}>
          <select name="line" className={field}>{order.lines.map((line) => <option key={line.id} value={line.id}>{line.sku}</option>)}</select>
          <input name="qty" className={field} required aria-label={t("inventory.fields.quantity")} />
          <button className={button} type="submit">{t("inventory.actions.receive")}</button>
        </form>
      )}
    </div>
  );
}

function SuppliersScreen() {
  const { t } = useTranslation();
  const owner = useIsOwner();
  const { inventory } = useServices();
  const [rows, setRows] = useState<Awaited<ReturnType<InventoryService["listSuppliers"]>>>([]);
  const [error, setError] = useState<AppError | null>(null);
  const [tick, setTick] = useState(0);
  function reload() {
    setTick((value) => value + 1);
  }
  useEffect(() => {
    let live = true;
    void inventory.listSuppliers().then(
      (next) => { if (live) setRows([...next]); },
      (cause: unknown) => { if (live) setError(toAppError(cause)); },
    );
    return () => { live = false; };
  }, [inventory, tick]);
  return (
    <div>
      <Notice error={error} />
      {owner && (
        <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void inventory.saveSupplier({
            code: textField(form, "code") || "" || null,
            name: textField(form, "name") || "",
            contactName: null, phone: null, email: null, address: null, gstin: null, stateCode: null,
            paymentTerms: null, leadTimeDays: null, notes: null, isActive: true,
          }).then(() => { event.currentTarget.reset(); reload(); }, (cause: unknown) => { setError(toAppError(cause)); });
        }}>
          <Label text={t("inventory.fields.name")}><input name="name" required className={field} /></Label>
          <Label text={t("inventory.fields.sku")}><input name="code" className={field} /></Label>
          <button className={button} type="submit">{t("common.save")}</button>
        </form>
      )}
      {rows.length === 0 ? <p className="text-zinc-500">{t("inventory.emptySuppliers")}</p> : (
        <ul className="text-[13px]">{rows.map((row) => <li key={row.id} className="border-t border-zinc-100 py-1">{row.code} · {row.name}{row.is_active ? "" : ` · ${t("inventory.status.inactive")}`}</li>)}</ul>
      )}
    </div>
  );
}

function MovementsScreen() {
  const { t } = useTranslation();
  const format = useFormat();
  const { inventory } = useServices();
  const [rows, setRows] = useState<Awaited<ReturnType<InventoryService["listMovements"]>> | null>(null);
  useEffect(() => {
    void inventory.listMovements({ limit: 100 }).then((next) => { setRows([...next]); }, () => { setRows([]); });
  }, [inventory]);
  if (rows === null) return <p className="text-zinc-500">{t("common.loading")}</p>;
  if (rows.length === 0) return <p className="text-zinc-500">{t("inventory.emptyMovements")}</p>;
  return (
    <table className="w-full text-left text-[13px]">
      <tbody>
        {rows.map((row) => (
          <tr key={row.id} className="border-t border-zinc-100">
            <td className="py-1">{row.sku}</td>
            <td>{row.movementType}</td>
            <td>{format.quantity(row.signedMilli)}</td>
            <td className="text-zinc-500">{row.notes}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ReportsScreen() {
  const { t } = useTranslation();
  const format = useFormat();
  const { inventory } = useServices();
  const [suggestions, setSuggestions] = useState<Awaited<ReturnType<InventoryService["suggestions"]>>>([]);
  const [alerts, setAlerts] = useState<Awaited<ReturnType<InventoryService["alerts"]>> | null>(null);
  useEffect(() => {
    void inventory.suggestions().then((rows) => { setSuggestions([...rows]); }, () => undefined);
    void inventory.alerts().then((rows) => { setAlerts([...rows]); }, () => undefined);
  }, [inventory]);
  return (
    <div>
      <button
        type="button"
        className={`${quiet} mb-4`}
        onClick={() => {
          void inventory.exportValuation().then((csv) => {
            const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
            const link = document.createElement("a");
            link.href = url;
            link.download = "inventory-valuation.csv";
            link.click();
            URL.revokeObjectURL(url);
          });
        }}
      >
        {t("inventory.actions.export")}
      </button>
      <h2 className="mb-2 font-semibold">{t("inventory.recommended")}</h2>
      {suggestions.length === 0 ? <p className="mb-4 text-zinc-500">{t("inventory.emptyAlerts")}</p> : (
        <table className="mb-4 w-full text-left text-[13px]">
          <tbody>
            {suggestions.map((row) => (
              <tr key={row.itemId} className="border-t border-zinc-100">
                <td className="py-1">{row.sku} · {row.name}</td>
                <td>{t("inventory.shortage")} {format.quantity(row.shortageMilli)}</td>
                <td>{t("inventory.recommended")} {format.quantity(row.recommendedMilli)}</td>
                <td>{row.supplierName ?? t("inventory.noSupplier")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h2 className="mb-2 font-semibold">{t("inventory.alertsTitle")}</h2>
      <AlertList alerts={alerts} />
    </div>
  );
}

function Label({ text, children }: { text: string; children: ReactNode }) {
  return (
    <label className="grid gap-1 text-[12px] text-zinc-600">
      {text}
      {children}
    </label>
  );
}
