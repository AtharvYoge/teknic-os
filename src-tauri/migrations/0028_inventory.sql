-- Inventory, manufacturing and purchasing.
-- Quantities are milli-units (3 decimal places): 1 piece = 1000, 2.5 m = 2500.
-- Money is integer paise. Costs are material costs, not selling prices.
-- stock_movements is the stock ledger and is append-only. On-hand is the sum of signed_milli.
-- inventory_balances is a cache updated in the same transaction as the ledger. It is not a second source of truth.
-- Reservations do not change on-hand. Available = on-hand - reserved.
-- Incoming is outstanding quantity on issued purchase orders and is not on-hand.
-- Weighted-average cost: balance value_paise is the on-hand material value. Issues take a half-up share.
-- A released manufacturing order keeps mo_requirements. Later BOM edits do not change them.
-- A BOM line set to CONSUME takes that item. EXPLODE uses the child active BOM and does not also consume the parent.
-- No fictional stock is inserted here. Seed rows are units, categories and the main store only.

CREATE TABLE inventory_categories (
  id          TEXT PRIMARY KEY CHECK (length(id) = 26),
  code        TEXT NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 20),
  name        TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  name_mr     TEXT NOT NULL CHECK (length(trim(name_mr)) BETWEEN 1 AND 80),
  kind        TEXT NOT NULL CHECK (kind IN (
                'RAW_MATERIAL','COMPONENT','SUBASSEMBLY','FINISHED_MACHINE',
                'CONSUMABLE','TOOL','PACKAGING','OTHER')),
  is_system   INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  sort_order  INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  created_at  TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX inventory_categories_code ON inventory_categories (code);

CREATE TABLE inventory_units (
  id               TEXT PRIMARY KEY CHECK (length(id) = 26),
  code             TEXT NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 12),
  name             TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  name_mr          TEXT NOT NULL CHECK (length(trim(name_mr)) BETWEEN 1 AND 40),
  allows_fraction  INTEGER NOT NULL CHECK (allows_fraction IN (0, 1)),
  is_system        INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
  is_active        INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at       TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX inventory_units_code ON inventory_units (code);

CREATE TABLE inventory_locations (
  id          TEXT PRIMARY KEY CHECK (length(id) = 26),
  code        TEXT NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 20),
  name        TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at  TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX inventory_locations_code ON inventory_locations (code);

CREATE TABLE suppliers (
  id              TEXT PRIMARY KEY CHECK (length(id) = 26),
  code            TEXT NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 20),
  name            TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  contact_name    TEXT CHECK (contact_name IS NULL OR length(contact_name) <= 200),
  phone           TEXT CHECK (phone IS NULL OR length(phone) <= 40),
  email           TEXT CHECK (email IS NULL OR length(email) <= 200),
  address         TEXT CHECK (address IS NULL OR length(address) <= 500),
  gstin           TEXT CHECK (gstin IS NULL OR length(gstin) = 15),
  state_code      TEXT CHECK (state_code IS NULL OR length(state_code) = 2),
  country         TEXT NOT NULL DEFAULT 'India' CHECK (length(country) BETWEEN 1 AND 80),
  payment_terms   TEXT CHECK (payment_terms IS NULL OR length(payment_terms) <= 200),
  lead_time_days  INTEGER CHECK (lead_time_days IS NULL OR (lead_time_days >= 0 AND lead_time_days <= 3650)),
  notes           TEXT CHECK (notes IS NULL OR length(notes) <= 2000),
  is_active       INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  created_by      TEXT,
  updated_by      TEXT
) STRICT;
CREATE UNIQUE INDEX suppliers_code ON suppliers (code);
CREATE INDEX suppliers_name ON suppliers (name);

CREATE TABLE inventory_items (
  id                          TEXT PRIMARY KEY CHECK (length(id) = 26),
  sku                         TEXT NOT NULL CHECK (length(trim(sku)) BETWEEN 1 AND 40),
  name                        TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  description                 TEXT CHECK (description IS NULL OR length(description) <= 2000),
  category_id                 TEXT NOT NULL REFERENCES inventory_categories (id),
  subcategory                 TEXT CHECK (subcategory IS NULL OR length(subcategory) <= 80),
  kind                        TEXT NOT NULL CHECK (kind IN (
                                'RAW_MATERIAL','COMPONENT','SUBASSEMBLY','FINISHED_MACHINE',
                                'CONSUMABLE','TOOL','PACKAGING','OTHER')),
  unit_id                     TEXT NOT NULL REFERENCES inventory_units (id),
  manufacturer                TEXT CHECK (manufacturer IS NULL OR length(manufacturer) <= 200),
  manufacturer_part_number    TEXT CHECK (manufacturer_part_number IS NULL OR length(manufacturer_part_number) <= 80),
  model_number                TEXT CHECK (model_number IS NULL OR length(model_number) <= 80),
  specification               TEXT CHECK (specification IS NULL OR length(specification) <= 2000),
  brand                       TEXT CHECK (brand IS NULL OR length(brand) <= 80),
  barcode                     TEXT CHECK (barcode IS NULL OR length(barcode) <= 80),
  hsn_sac                     TEXT CHECK (hsn_sac IS NULL OR (hsn_sac NOT GLOB '*[^0-9]*' AND length(hsn_sac) IN (4, 6, 8))),
  notes                       TEXT CHECK (notes IS NULL OR length(notes) <= 4000),
  is_active                   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  track_stock                 INTEGER NOT NULL DEFAULT 1 CHECK (track_stock IN (0, 1)),
  allow_negative              INTEGER NOT NULL DEFAULT 0 CHECK (allow_negative IN (0, 1)),
  is_manufactured             INTEGER NOT NULL DEFAULT 0 CHECK (is_manufactured IN (0, 1)),
  preferred_supplier_id       TEXT REFERENCES suppliers (id),
  last_purchase_price_paise   INTEGER CHECK (last_purchase_price_paise IS NULL OR last_purchase_price_paise >= 0),
  estimated_cost_paise        INTEGER CHECK (estimated_cost_paise IS NULL OR estimated_cost_paise >= 0),
  currency                    TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  gst_rate_bp                 INTEGER CHECK (gst_rate_bp IS NULL OR gst_rate_bp IN (0, 500, 1200, 1800, 2800)),
  lead_time_days              INTEGER CHECK (lead_time_days IS NULL OR (lead_time_days >= 0 AND lead_time_days <= 3650)),
  moq_milli                   INTEGER NOT NULL DEFAULT 0 CHECK (moq_milli >= 0),
  order_multiple_milli        INTEGER NOT NULL DEFAULT 0 CHECK (order_multiple_milli >= 0),
  min_stock_milli             INTEGER NOT NULL DEFAULT 0 CHECK (min_stock_milli >= 0),
  reorder_point_milli         INTEGER NOT NULL DEFAULT 0 CHECK (reorder_point_milli >= 0),
  target_stock_milli          INTEGER NOT NULL DEFAULT 0 CHECK (target_stock_milli >= 0),
  reorder_qty_milli           INTEGER NOT NULL DEFAULT 0 CHECK (reorder_qty_milli >= 0),
  location_id                 TEXT REFERENCES inventory_locations (id),
  bin                         TEXT CHECK (bin IS NULL OR length(bin) <= 40),
  product_id                  TEXT REFERENCES products (id),
  purchase_unit_id            TEXT REFERENCES inventory_units (id),
  purchase_factor_milli       INTEGER NOT NULL DEFAULT 1000 CHECK (purchase_factor_milli > 0),
  created_at                  TEXT NOT NULL,
  updated_at                  TEXT NOT NULL,
  created_by                  TEXT,
  updated_by                  TEXT
) STRICT;
CREATE UNIQUE INDEX inventory_items_sku ON inventory_items (sku);
CREATE UNIQUE INDEX inventory_items_product ON inventory_items (product_id) WHERE product_id IS NOT NULL;
CREATE INDEX inventory_items_category ON inventory_items (category_id);
CREATE INDEX inventory_items_name ON inventory_items (name);
CREATE INDEX inventory_items_supplier ON inventory_items (preferred_supplier_id);

CREATE TABLE item_suppliers (
  id                   TEXT PRIMARY KEY CHECK (length(id) = 26),
  item_id              TEXT NOT NULL REFERENCES inventory_items (id),
  supplier_id          TEXT NOT NULL REFERENCES suppliers (id),
  supplier_sku         TEXT CHECK (supplier_sku IS NULL OR length(supplier_sku) <= 80),
  last_quoted_paise    INTEGER CHECK (last_quoted_paise IS NULL OR last_quoted_paise >= 0),
  last_purchase_paise  INTEGER CHECK (last_purchase_paise IS NULL OR last_purchase_paise >= 0),
  lead_time_days       INTEGER CHECK (lead_time_days IS NULL OR (lead_time_days >= 0 AND lead_time_days <= 3650)),
  moq_milli            INTEGER NOT NULL DEFAULT 0 CHECK (moq_milli >= 0),
  order_multiple_milli INTEGER NOT NULL DEFAULT 0 CHECK (order_multiple_milli >= 0),
  notes                TEXT CHECK (notes IS NULL OR length(notes) <= 1000),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  UNIQUE (item_id, supplier_id)
) STRICT;
CREATE INDEX item_suppliers_supplier ON item_suppliers (supplier_id);

CREATE TABLE inventory_balances (
  item_id         TEXT PRIMARY KEY REFERENCES inventory_items (id),
  on_hand_milli   INTEGER NOT NULL DEFAULT 0,
  reserved_milli  INTEGER NOT NULL DEFAULT 0 CHECK (reserved_milli >= 0),
  value_paise     INTEGER NOT NULL DEFAULT 0 CHECK (value_paise >= 0),
  updated_at      TEXT NOT NULL
) STRICT;

CREATE TABLE inventory_counters (
  name        TEXT PRIMARY KEY CHECK (length(name) BETWEEN 1 AND 20),
  next_value  INTEGER NOT NULL CHECK (next_value >= 1)
) STRICT;

CREATE TABLE bom_revisions (
  id                TEXT PRIMARY KEY CHECK (length(id) = 26),
  finished_item_id  TEXT NOT NULL REFERENCES inventory_items (id),
  product_id        TEXT REFERENCES products (id),
  revision_no       INTEGER NOT NULL CHECK (revision_no >= 1),
  name              TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  description       TEXT CHECK (description IS NULL OR length(description) <= 2000),
  status            TEXT NOT NULL CHECK (status IN ('DRAFT','ACTIVE','SUPERSEDED','ARCHIVED')),
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  created_by        TEXT,
  approved_by       TEXT,
  approved_at       TEXT,
  UNIQUE (finished_item_id, revision_no)
) STRICT;
CREATE UNIQUE INDEX bom_one_active ON bom_revisions (finished_item_id) WHERE status = 'ACTIVE';
CREATE INDEX bom_revisions_product ON bom_revisions (product_id);

CREATE TABLE bom_lines (
  id              TEXT PRIMARY KEY CHECK (length(id) = 26),
  revision_id     TEXT NOT NULL REFERENCES bom_revisions (id),
  line_no         INTEGER NOT NULL CHECK (line_no >= 1),
  item_id         TEXT NOT NULL REFERENCES inventory_items (id),
  quantity_milli  INTEGER NOT NULL CHECK (quantity_milli > 0),
  wastage_bp      INTEGER NOT NULL DEFAULT 0 CHECK (wastage_bp >= 0 AND wastage_bp <= 10000),
  consume_mode    TEXT NOT NULL CHECK (consume_mode IN ('CONSUME','EXPLODE')),
  group_name      TEXT CHECK (group_name IS NULL OR length(group_name) <= 80),
  notes           TEXT CHECK (notes IS NULL OR length(notes) <= 500),
  UNIQUE (revision_id, item_id),
  UNIQUE (revision_id, line_no)
) STRICT;
CREATE INDEX bom_lines_item ON bom_lines (item_id);

CREATE TABLE manufacturing_orders (
  id                    TEXT PRIMARY KEY CHECK (length(id) = 26),
  order_number          TEXT NOT NULL CHECK (length(order_number) BETWEEN 4 AND 20),
  product_id            TEXT REFERENCES products (id),
  finished_item_id      TEXT NOT NULL REFERENCES inventory_items (id),
  quantity_milli        INTEGER NOT NULL CHECK (quantity_milli > 0),
  completed_milli       INTEGER NOT NULL DEFAULT 0 CHECK (completed_milli >= 0 AND completed_milli <= quantity_milli),
  bom_revision_id       TEXT REFERENCES bom_revisions (id),
  planned_start         TEXT,
  expected_completion   TEXT,
  priority              TEXT NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW','NORMAL','HIGH','URGENT')),
  status                TEXT NOT NULL CHECK (status IN ('DRAFT','PLANNED','RELEASED','IN_PROGRESS','ON_HOLD','COMPLETED','CANCELLED')),
  customer_id           TEXT REFERENCES customers (id),
  document_id           TEXT,
  notes                 TEXT CHECK (notes IS NULL OR length(notes) <= 2000),
  assignee_user_id      TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  created_by            TEXT,
  updated_by            TEXT
) STRICT;
CREATE UNIQUE INDEX manufacturing_orders_number ON manufacturing_orders (order_number);
CREATE INDEX manufacturing_orders_status ON manufacturing_orders (status);
CREATE INDEX manufacturing_orders_item ON manufacturing_orders (finished_item_id);

CREATE TABLE mo_requirements (
  id                      TEXT PRIMARY KEY CHECK (length(id) = 26),
  manufacturing_order_id  TEXT NOT NULL REFERENCES manufacturing_orders (id),
  item_id                 TEXT NOT NULL REFERENCES inventory_items (id),
  quantity_milli          INTEGER NOT NULL CHECK (quantity_milli > 0),
  unit_id                 TEXT NOT NULL REFERENCES inventory_units (id),
  group_name              TEXT,
  notes                   TEXT,
  UNIQUE (manufacturing_order_id, item_id)
) STRICT;

CREATE TABLE stock_movements (
  id                TEXT PRIMARY KEY CHECK (length(id) = 26),
  item_id           TEXT NOT NULL REFERENCES inventory_items (id),
  signed_milli      INTEGER NOT NULL CHECK (signed_milli != 0),
  unit_id           TEXT NOT NULL REFERENCES inventory_units (id),
  movement_type     TEXT NOT NULL CHECK (movement_type IN (
                      'OPENING_BALANCE','PURCHASE_RECEIPT','MANUFACTURING_ISSUE','MANUFACTURING_RETURN',
                      'PRODUCTION_RECEIPT','SALES_DISPATCH','ADJUSTMENT_IN','ADJUSTMENT_OUT',
                      'SUPPLIER_RETURN','REVERSAL')),
  source_type       TEXT NOT NULL CHECK (length(source_type) BETWEEN 1 AND 40),
  source_id         TEXT NOT NULL CHECK (length(source_id) BETWEEN 1 AND 40),
  occurred_at       TEXT NOT NULL,
  user_id           TEXT,
  notes             TEXT CHECK (notes IS NULL OR length(notes) <= 1000),
  unit_cost_paise   INTEGER NOT NULL CHECK (unit_cost_paise >= 0),
  value_paise       INTEGER NOT NULL,
  location_id       TEXT REFERENCES inventory_locations (id),
  reversal_of_id    TEXT REFERENCES stock_movements (id),
  idempotency_key   TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 80),
  created_at        TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX stock_movements_idempotency ON stock_movements (idempotency_key);
CREATE INDEX stock_movements_item ON stock_movements (item_id, created_at);
CREATE INDEX stock_movements_source ON stock_movements (source_type, source_id);

CREATE TABLE reservation_entries (
  id                      TEXT PRIMARY KEY CHECK (length(id) = 26),
  item_id                 TEXT NOT NULL REFERENCES inventory_items (id),
  manufacturing_order_id  TEXT NOT NULL REFERENCES manufacturing_orders (id),
  signed_milli            INTEGER NOT NULL CHECK (signed_milli != 0),
  reason                  TEXT NOT NULL CHECK (reason IN ('RESERVE','RELEASE','ISSUE')),
  user_id                 TEXT,
  idempotency_key         TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 80),
  created_at              TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX reservation_entries_idempotency ON reservation_entries (idempotency_key);
CREATE INDEX reservation_entries_mo ON reservation_entries (manufacturing_order_id, item_id);

CREATE TABLE mo_completions (
  id                      TEXT PRIMARY KEY CHECK (length(id) = 26),
  manufacturing_order_id  TEXT NOT NULL REFERENCES manufacturing_orders (id),
  quantity_milli          INTEGER NOT NULL CHECK (quantity_milli > 0),
  serial_number           TEXT CHECK (serial_number IS NULL OR length(serial_number) BETWEEN 1 AND 40),
  notes                   TEXT CHECK (notes IS NULL OR length(notes) <= 1000),
  material_cost_paise     INTEGER NOT NULL CHECK (material_cost_paise >= 0),
  movement_id             TEXT NOT NULL REFERENCES stock_movements (id),
  user_id                 TEXT,
  completed_at            TEXT NOT NULL,
  idempotency_key         TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 80)
) STRICT;
CREATE UNIQUE INDEX mo_completions_idempotency ON mo_completions (idempotency_key);
CREATE UNIQUE INDEX mo_completions_serial ON mo_completions (serial_number) WHERE serial_number IS NOT NULL;

CREATE TABLE finished_serials (
  id                      TEXT PRIMARY KEY CHECK (length(id) = 26),
  serial_number           TEXT NOT NULL CHECK (length(serial_number) BETWEEN 1 AND 40),
  item_id                 TEXT NOT NULL REFERENCES inventory_items (id),
  manufacturing_order_id  TEXT NOT NULL REFERENCES manufacturing_orders (id),
  completion_id           TEXT NOT NULL REFERENCES mo_completions (id),
  status                  TEXT NOT NULL CHECK (status IN ('IN_STOCK','DISPATCHED')),
  dispatch_id             TEXT,
  notes                   TEXT,
  created_at              TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX finished_serials_number ON finished_serials (serial_number);

CREATE TABLE purchase_requirements (
  id                  TEXT PRIMARY KEY CHECK (length(id) = 26),
  requirement_number  TEXT NOT NULL CHECK (length(requirement_number) BETWEEN 4 AND 20),
  status              TEXT NOT NULL CHECK (status IN ('OPEN','CONVERTED','CANCELLED')),
  priority            TEXT NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW','NORMAL','HIGH','URGENT')),
  notes               TEXT CHECK (notes IS NULL OR length(notes) <= 2000),
  created_at          TEXT NOT NULL,
  created_by          TEXT
) STRICT;
CREATE UNIQUE INDEX purchase_requirements_number ON purchase_requirements (requirement_number);

CREATE TABLE purchase_requirement_lines (
  id                      TEXT PRIMARY KEY CHECK (length(id) = 26),
  requirement_id          TEXT NOT NULL REFERENCES purchase_requirements (id),
  item_id                 TEXT NOT NULL REFERENCES inventory_items (id),
  quantity_milli          INTEGER NOT NULL CHECK (quantity_milli > 0),
  reason                  TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 200),
  manufacturing_order_id  TEXT REFERENCES manufacturing_orders (id),
  supplier_id             TEXT REFERENCES suppliers (id),
  estimated_price_paise   INTEGER CHECK (estimated_price_paise IS NULL OR estimated_price_paise >= 0),
  lead_time_days          INTEGER CHECK (lead_time_days IS NULL OR lead_time_days >= 0)
) STRICT;

CREATE TABLE purchase_orders (
  id            TEXT PRIMARY KEY CHECK (length(id) = 26),
  order_number  TEXT NOT NULL CHECK (length(order_number) BETWEEN 4 AND 20),
  supplier_id   TEXT NOT NULL REFERENCES suppliers (id),
  order_date    TEXT NOT NULL,
  expected_date TEXT,
  status        TEXT NOT NULL CHECK (status IN ('DRAFT','ISSUED','PARTIALLY_RECEIVED','RECEIVED','CANCELLED')),
  notes         TEXT CHECK (notes IS NULL OR length(notes) <= 2000),
  subtotal_paise INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_paise >= 0),
  tax_paise      INTEGER NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  total_paise    INTEGER NOT NULL DEFAULT 0 CHECK (total_paise >= 0),
  revision_no    INTEGER NOT NULL DEFAULT 1 CHECK (revision_no >= 1),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  created_by     TEXT,
  updated_by     TEXT
) STRICT;
CREATE UNIQUE INDEX purchase_orders_number ON purchase_orders (order_number);
CREATE INDEX purchase_orders_supplier ON purchase_orders (supplier_id);
CREATE INDEX purchase_orders_status ON purchase_orders (status);

CREATE TABLE purchase_order_lines (
  id                  TEXT PRIMARY KEY CHECK (length(id) = 26),
  purchase_order_id   TEXT NOT NULL REFERENCES purchase_orders (id),
  line_no             INTEGER NOT NULL CHECK (line_no >= 1),
  item_id             TEXT NOT NULL REFERENCES inventory_items (id),
  quantity_milli      INTEGER NOT NULL CHECK (quantity_milli > 0),
  received_milli      INTEGER NOT NULL DEFAULT 0 CHECK (received_milli >= 0 AND received_milli <= quantity_milli),
  unit_price_paise    INTEGER NOT NULL CHECK (unit_price_paise >= 0),
  gst_rate_bp         INTEGER NOT NULL DEFAULT 0 CHECK (gst_rate_bp IN (0, 500, 1200, 1800, 2800)),
  notes               TEXT CHECK (notes IS NULL OR length(notes) <= 500),
  UNIQUE (purchase_order_id, line_no)
) STRICT;
CREATE INDEX purchase_order_lines_item ON purchase_order_lines (item_id);

CREATE TABLE goods_receipts (
  id                 TEXT PRIMARY KEY CHECK (length(id) = 26),
  purchase_order_id  TEXT NOT NULL REFERENCES purchase_orders (id),
  received_at        TEXT NOT NULL,
  user_id            TEXT,
  notes              TEXT CHECK (notes IS NULL OR length(notes) <= 1000),
  idempotency_key    TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 80)
) STRICT;
CREATE UNIQUE INDEX goods_receipts_idempotency ON goods_receipts (idempotency_key);

CREATE TABLE goods_receipt_lines (
  id                      TEXT PRIMARY KEY CHECK (length(id) = 26),
  receipt_id              TEXT NOT NULL REFERENCES goods_receipts (id),
  purchase_order_line_id  TEXT NOT NULL REFERENCES purchase_order_lines (id),
  item_id                 TEXT NOT NULL REFERENCES inventory_items (id),
  quantity_milli          INTEGER NOT NULL CHECK (quantity_milli > 0),
  unit_cost_paise         INTEGER NOT NULL CHECK (unit_cost_paise >= 0),
  movement_id             TEXT NOT NULL REFERENCES stock_movements (id)
) STRICT;

CREATE TABLE supplier_returns (
  id               TEXT PRIMARY KEY CHECK (length(id) = 26),
  supplier_id      TEXT NOT NULL REFERENCES suppliers (id),
  receipt_line_id  TEXT REFERENCES goods_receipt_lines (id),
  item_id          TEXT NOT NULL REFERENCES inventory_items (id),
  quantity_milli   INTEGER NOT NULL CHECK (quantity_milli > 0),
  movement_id      TEXT NOT NULL REFERENCES stock_movements (id),
  notes            TEXT NOT NULL CHECK (length(notes) BETWEEN 1 AND 1000),
  user_id          TEXT,
  returned_at      TEXT NOT NULL,
  idempotency_key  TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 80)
) STRICT;
CREATE UNIQUE INDEX supplier_returns_idempotency ON supplier_returns (idempotency_key);

CREATE TABLE dispatches (
  id               TEXT PRIMARY KEY CHECK (length(id) = 26),
  item_id          TEXT NOT NULL REFERENCES inventory_items (id),
  quantity_milli   INTEGER NOT NULL CHECK (quantity_milli > 0),
  document_id      TEXT,
  serial_id        TEXT REFERENCES finished_serials (id),
  movement_id      TEXT NOT NULL REFERENCES stock_movements (id),
  notes            TEXT CHECK (notes IS NULL OR length(notes) <= 1000),
  user_id          TEXT,
  dispatched_at    TEXT NOT NULL,
  idempotency_key  TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 80)
) STRICT;
CREATE UNIQUE INDEX dispatches_idempotency ON dispatches (idempotency_key);
CREATE UNIQUE INDEX dispatches_document_item ON dispatches (document_id, item_id) WHERE document_id IS NOT NULL;

CREATE TABLE inventory_operations (
  idempotency_key  TEXT PRIMARY KEY CHECK (length(idempotency_key) BETWEEN 8 AND 80),
  operation        TEXT NOT NULL,
  entity_id        TEXT NOT NULL,
  created_at       TEXT NOT NULL
) STRICT;

CREATE TABLE alert_acknowledgements (
  alert_key         TEXT PRIMARY KEY CHECK (length(alert_key) BETWEEN 3 AND 80),
  user_id           TEXT,
  acknowledged_at   TEXT NOT NULL,
  note              TEXT CHECK (note IS NULL OR length(note) <= 500)
) STRICT;

CREATE VIEW inventory_incoming AS
SELECT l.item_id AS item_id,
       SUM(l.quantity_milli - l.received_milli) AS incoming_milli
FROM purchase_order_lines l
JOIN purchase_orders p ON p.id = l.purchase_order_id
WHERE p.status IN ('ISSUED', 'PARTIALLY_RECEIVED')
GROUP BY l.item_id;

CREATE VIEW inventory_balance_check AS
SELECT b.item_id AS item_id,
       b.on_hand_milli AS cached_on_hand,
       COALESCE((SELECT SUM(m.signed_milli) FROM stock_movements m WHERE m.item_id = b.item_id), 0) AS ledger_on_hand,
       b.reserved_milli AS cached_reserved,
       COALESCE((SELECT SUM(r.signed_milli) FROM reservation_entries r WHERE r.item_id = b.item_id), 0) AS ledger_reserved,
       b.value_paise AS value_paise
FROM inventory_balances b;

CREATE TRIGGER stock_movements_no_negative
BEFORE INSERT ON stock_movements
WHEN NEW.signed_milli < 0
 AND COALESCE((SELECT allow_negative FROM inventory_items WHERE id = NEW.item_id), 0) = 0
 AND COALESCE((SELECT on_hand_milli FROM inventory_balances WHERE item_id = NEW.item_id), 0) + NEW.signed_milli < 0
BEGIN
  SELECT RAISE(ABORT, 'negative stock is not allowed');
END;

CREATE TRIGGER reservation_entries_available
BEFORE INSERT ON reservation_entries
WHEN NEW.signed_milli > 0
 AND COALESCE((SELECT on_hand_milli - reserved_milli FROM inventory_balances WHERE item_id = NEW.item_id), 0) < NEW.signed_milli
BEGIN
  SELECT RAISE(ABORT, 'not enough available stock to reserve');
END;

CREATE TRIGGER reservation_entries_no_negative
BEFORE INSERT ON reservation_entries
WHEN NEW.signed_milli < 0
 AND COALESCE((SELECT reserved_milli FROM inventory_balances WHERE item_id = NEW.item_id), 0) + NEW.signed_milli < 0
BEGIN
  SELECT RAISE(ABORT, 'reservation cannot go negative');
END;

CREATE TRIGGER stock_movements_no_update
BEFORE UPDATE ON stock_movements
WHEN OLD.id IS NOT NEW.id
  OR OLD.item_id IS NOT NEW.item_id
  OR OLD.signed_milli IS NOT NEW.signed_milli
  OR OLD.unit_id IS NOT NEW.unit_id
  OR OLD.movement_type IS NOT NEW.movement_type
  OR OLD.source_type IS NOT NEW.source_type
  OR OLD.source_id IS NOT NEW.source_id
  OR OLD.occurred_at IS NOT NEW.occurred_at
  OR OLD.user_id IS NOT NEW.user_id
  OR OLD.notes IS NOT NEW.notes
  OR OLD.unit_cost_paise IS NOT NEW.unit_cost_paise
  OR OLD.value_paise IS NOT NEW.value_paise
  OR OLD.location_id IS NOT NEW.location_id
  OR OLD.reversal_of_id IS NOT NEW.reversal_of_id
  OR OLD.idempotency_key IS NOT NEW.idempotency_key
  OR OLD.created_at IS NOT NEW.created_at
BEGIN
  SELECT RAISE(ABORT, 'stock_movements is append-only');
END;

CREATE TRIGGER stock_movements_no_delete
BEFORE DELETE ON stock_movements
BEGIN
  SELECT RAISE(ABORT, 'stock_movements is append-only');
END;

CREATE TRIGGER reservation_entries_no_update
BEFORE UPDATE ON reservation_entries
WHEN OLD.id IS NOT NEW.id
  OR OLD.item_id IS NOT NEW.item_id
  OR OLD.manufacturing_order_id IS NOT NEW.manufacturing_order_id
  OR OLD.signed_milli IS NOT NEW.signed_milli
  OR OLD.reason IS NOT NEW.reason
  OR OLD.user_id IS NOT NEW.user_id
  OR OLD.idempotency_key IS NOT NEW.idempotency_key
  OR OLD.created_at IS NOT NEW.created_at
BEGIN
  SELECT RAISE(ABORT, 'reservation_entries is append-only');
END;

CREATE TRIGGER reservation_entries_no_delete
BEFORE DELETE ON reservation_entries
BEGIN
  SELECT RAISE(ABORT, 'reservation_entries is append-only');
END;

CREATE TRIGGER mo_requirements_no_update
BEFORE UPDATE ON mo_requirements
WHEN OLD.id IS NOT NEW.id
  OR OLD.manufacturing_order_id IS NOT NEW.manufacturing_order_id
  OR OLD.item_id IS NOT NEW.item_id
  OR OLD.quantity_milli IS NOT NEW.quantity_milli
  OR OLD.unit_id IS NOT NEW.unit_id
  OR OLD.group_name IS NOT NEW.group_name
  OR OLD.notes IS NOT NEW.notes
BEGIN
  SELECT RAISE(ABORT, 'mo_requirements is append-only');
END;

CREATE TRIGGER mo_requirements_no_delete
BEFORE DELETE ON mo_requirements
BEGIN
  SELECT RAISE(ABORT, 'mo_requirements is append-only');
END;

CREATE TRIGGER goods_receipts_no_update
BEFORE UPDATE ON goods_receipts
WHEN OLD.id IS NOT NEW.id
  OR OLD.purchase_order_id IS NOT NEW.purchase_order_id
  OR OLD.received_at IS NOT NEW.received_at
  OR OLD.user_id IS NOT NEW.user_id
  OR OLD.notes IS NOT NEW.notes
  OR OLD.idempotency_key IS NOT NEW.idempotency_key
BEGIN
  SELECT RAISE(ABORT, 'goods_receipts is append-only');
END;

CREATE TRIGGER goods_receipts_no_delete
BEFORE DELETE ON goods_receipts
BEGIN
  SELECT RAISE(ABORT, 'goods_receipts is append-only');
END;

CREATE TRIGGER goods_receipt_lines_no_update
BEFORE UPDATE ON goods_receipt_lines
WHEN OLD.id IS NOT NEW.id
  OR OLD.receipt_id IS NOT NEW.receipt_id
  OR OLD.purchase_order_line_id IS NOT NEW.purchase_order_line_id
  OR OLD.item_id IS NOT NEW.item_id
  OR OLD.quantity_milli IS NOT NEW.quantity_milli
  OR OLD.unit_cost_paise IS NOT NEW.unit_cost_paise
  OR OLD.movement_id IS NOT NEW.movement_id
BEGIN
  SELECT RAISE(ABORT, 'goods_receipt_lines is append-only');
END;

CREATE TRIGGER goods_receipt_lines_no_delete
BEFORE DELETE ON goods_receipt_lines
BEGIN
  SELECT RAISE(ABORT, 'goods_receipt_lines is append-only');
END;

CREATE TRIGGER supplier_returns_no_update
BEFORE UPDATE ON supplier_returns
WHEN OLD.id IS NOT NEW.id
  OR OLD.supplier_id IS NOT NEW.supplier_id
  OR OLD.receipt_line_id IS NOT NEW.receipt_line_id
  OR OLD.item_id IS NOT NEW.item_id
  OR OLD.quantity_milli IS NOT NEW.quantity_milli
  OR OLD.movement_id IS NOT NEW.movement_id
  OR OLD.notes IS NOT NEW.notes
  OR OLD.user_id IS NOT NEW.user_id
  OR OLD.returned_at IS NOT NEW.returned_at
  OR OLD.idempotency_key IS NOT NEW.idempotency_key
BEGIN
  SELECT RAISE(ABORT, 'supplier_returns is append-only');
END;

CREATE TRIGGER supplier_returns_no_delete
BEFORE DELETE ON supplier_returns
BEGIN
  SELECT RAISE(ABORT, 'supplier_returns is append-only');
END;

CREATE TRIGGER mo_completions_no_update
BEFORE UPDATE ON mo_completions
WHEN OLD.id IS NOT NEW.id
  OR OLD.manufacturing_order_id IS NOT NEW.manufacturing_order_id
  OR OLD.quantity_milli IS NOT NEW.quantity_milli
  OR OLD.serial_number IS NOT NEW.serial_number
  OR OLD.notes IS NOT NEW.notes
  OR OLD.material_cost_paise IS NOT NEW.material_cost_paise
  OR OLD.movement_id IS NOT NEW.movement_id
  OR OLD.user_id IS NOT NEW.user_id
  OR OLD.completed_at IS NOT NEW.completed_at
  OR OLD.idempotency_key IS NOT NEW.idempotency_key
BEGIN
  SELECT RAISE(ABORT, 'mo_completions is append-only');
END;

CREATE TRIGGER mo_completions_no_delete
BEFORE DELETE ON mo_completions
BEGIN
  SELECT RAISE(ABORT, 'mo_completions is append-only');
END;

CREATE TRIGGER dispatches_no_update
BEFORE UPDATE ON dispatches
WHEN OLD.id IS NOT NEW.id
  OR OLD.item_id IS NOT NEW.item_id
  OR OLD.quantity_milli IS NOT NEW.quantity_milli
  OR OLD.document_id IS NOT NEW.document_id
  OR OLD.serial_id IS NOT NEW.serial_id
  OR OLD.movement_id IS NOT NEW.movement_id
  OR OLD.notes IS NOT NEW.notes
  OR OLD.user_id IS NOT NEW.user_id
  OR OLD.dispatched_at IS NOT NEW.dispatched_at
  OR OLD.idempotency_key IS NOT NEW.idempotency_key
BEGIN
  SELECT RAISE(ABORT, 'dispatches is append-only');
END;

CREATE TRIGGER dispatches_no_delete
BEFORE DELETE ON dispatches
BEGIN
  SELECT RAISE(ABORT, 'dispatches is append-only');
END;

CREATE TRIGGER inventory_operations_no_update
BEFORE UPDATE ON inventory_operations
WHEN OLD.idempotency_key IS NOT NEW.idempotency_key
  OR OLD.operation IS NOT NEW.operation
  OR OLD.entity_id IS NOT NEW.entity_id
  OR OLD.created_at IS NOT NEW.created_at
BEGIN
  SELECT RAISE(ABORT, 'inventory_operations is append-only');
END;

CREATE TRIGGER inventory_operations_no_delete
BEFORE DELETE ON inventory_operations
BEGIN
  SELECT RAISE(ABORT, 'inventory_operations is append-only');
END;


CREATE TRIGGER sync_inventory_categories_insert AFTER INSERT ON inventory_categories
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_categories', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_inventory_categories_update AFTER UPDATE ON inventory_categories
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_categories', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_inventory_categories_delete AFTER DELETE ON inventory_categories
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_categories', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_inventory_units_insert AFTER INSERT ON inventory_units
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_units', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_inventory_units_update AFTER UPDATE ON inventory_units
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_units', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_inventory_units_delete AFTER DELETE ON inventory_units
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_units', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_inventory_locations_insert AFTER INSERT ON inventory_locations
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_locations', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_inventory_locations_update AFTER UPDATE ON inventory_locations
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_locations', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_inventory_locations_delete AFTER DELETE ON inventory_locations
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_locations', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_suppliers_insert AFTER INSERT ON suppliers
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('suppliers', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_suppliers_update AFTER UPDATE ON suppliers
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('suppliers', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_suppliers_delete AFTER DELETE ON suppliers
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('suppliers', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_inventory_items_insert AFTER INSERT ON inventory_items
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_items', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_inventory_items_update AFTER UPDATE ON inventory_items
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_items', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_inventory_items_delete AFTER DELETE ON inventory_items
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_items', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_item_suppliers_insert AFTER INSERT ON item_suppliers
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('item_suppliers', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_item_suppliers_update AFTER UPDATE ON item_suppliers
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('item_suppliers', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_item_suppliers_delete AFTER DELETE ON item_suppliers
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('item_suppliers', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_inventory_balances_insert AFTER INSERT ON inventory_balances
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_balances', json_array(NEW.item_id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_inventory_balances_update AFTER UPDATE ON inventory_balances
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_balances', json_array(NEW.item_id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_inventory_balances_delete AFTER DELETE ON inventory_balances
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_balances', json_array(OLD.item_id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_inventory_counters_insert AFTER INSERT ON inventory_counters
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_counters', json_array(NEW.name), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_inventory_counters_update AFTER UPDATE ON inventory_counters
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_counters', json_array(NEW.name), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_inventory_counters_delete AFTER DELETE ON inventory_counters
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_counters', json_array(OLD.name), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_bom_revisions_insert AFTER INSERT ON bom_revisions
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('bom_revisions', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_bom_revisions_update AFTER UPDATE ON bom_revisions
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('bom_revisions', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_bom_revisions_delete AFTER DELETE ON bom_revisions
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('bom_revisions', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_bom_lines_insert AFTER INSERT ON bom_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('bom_lines', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_bom_lines_update AFTER UPDATE ON bom_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('bom_lines', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_bom_lines_delete AFTER DELETE ON bom_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('bom_lines', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_manufacturing_orders_insert AFTER INSERT ON manufacturing_orders
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('manufacturing_orders', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_manufacturing_orders_update AFTER UPDATE ON manufacturing_orders
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('manufacturing_orders', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_manufacturing_orders_delete AFTER DELETE ON manufacturing_orders
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('manufacturing_orders', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_mo_requirements_insert AFTER INSERT ON mo_requirements
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('mo_requirements', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_mo_requirements_update AFTER UPDATE ON mo_requirements
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('mo_requirements', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_mo_requirements_delete AFTER DELETE ON mo_requirements
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('mo_requirements', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_stock_movements_insert AFTER INSERT ON stock_movements
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('stock_movements', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_stock_movements_update AFTER UPDATE ON stock_movements
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('stock_movements', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_stock_movements_delete AFTER DELETE ON stock_movements
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('stock_movements', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_reservation_entries_insert AFTER INSERT ON reservation_entries
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('reservation_entries', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_reservation_entries_update AFTER UPDATE ON reservation_entries
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('reservation_entries', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_reservation_entries_delete AFTER DELETE ON reservation_entries
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('reservation_entries', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_mo_completions_insert AFTER INSERT ON mo_completions
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('mo_completions', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_mo_completions_update AFTER UPDATE ON mo_completions
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('mo_completions', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_mo_completions_delete AFTER DELETE ON mo_completions
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('mo_completions', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_finished_serials_insert AFTER INSERT ON finished_serials
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('finished_serials', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_finished_serials_update AFTER UPDATE ON finished_serials
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('finished_serials', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_finished_serials_delete AFTER DELETE ON finished_serials
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('finished_serials', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_purchase_requirements_insert AFTER INSERT ON purchase_requirements
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('purchase_requirements', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_purchase_requirements_update AFTER UPDATE ON purchase_requirements
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('purchase_requirements', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_purchase_requirements_delete AFTER DELETE ON purchase_requirements
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('purchase_requirements', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_purchase_requirement_lines_insert AFTER INSERT ON purchase_requirement_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('purchase_requirement_lines', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_purchase_requirement_lines_update AFTER UPDATE ON purchase_requirement_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('purchase_requirement_lines', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_purchase_requirement_lines_delete AFTER DELETE ON purchase_requirement_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('purchase_requirement_lines', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_purchase_orders_insert AFTER INSERT ON purchase_orders
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('purchase_orders', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_purchase_orders_update AFTER UPDATE ON purchase_orders
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('purchase_orders', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_purchase_orders_delete AFTER DELETE ON purchase_orders
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('purchase_orders', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_purchase_order_lines_insert AFTER INSERT ON purchase_order_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('purchase_order_lines', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_purchase_order_lines_update AFTER UPDATE ON purchase_order_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('purchase_order_lines', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_purchase_order_lines_delete AFTER DELETE ON purchase_order_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('purchase_order_lines', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_goods_receipts_insert AFTER INSERT ON goods_receipts
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('goods_receipts', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_goods_receipts_update AFTER UPDATE ON goods_receipts
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('goods_receipts', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_goods_receipts_delete AFTER DELETE ON goods_receipts
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('goods_receipts', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_goods_receipt_lines_insert AFTER INSERT ON goods_receipt_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('goods_receipt_lines', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_goods_receipt_lines_update AFTER UPDATE ON goods_receipt_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('goods_receipt_lines', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_goods_receipt_lines_delete AFTER DELETE ON goods_receipt_lines
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('goods_receipt_lines', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_supplier_returns_insert AFTER INSERT ON supplier_returns
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('supplier_returns', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_supplier_returns_update AFTER UPDATE ON supplier_returns
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('supplier_returns', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_supplier_returns_delete AFTER DELETE ON supplier_returns
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('supplier_returns', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_dispatches_insert AFTER INSERT ON dispatches
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('dispatches', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_dispatches_update AFTER UPDATE ON dispatches
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('dispatches', json_array(NEW.id), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_dispatches_delete AFTER DELETE ON dispatches
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('dispatches', json_array(OLD.id), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_inventory_operations_insert AFTER INSERT ON inventory_operations
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_operations', json_array(NEW.idempotency_key), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_inventory_operations_update AFTER UPDATE ON inventory_operations
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_operations', json_array(NEW.idempotency_key), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_inventory_operations_delete AFTER DELETE ON inventory_operations
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('inventory_operations', json_array(OLD.idempotency_key), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;

CREATE TRIGGER sync_alert_acknowledgements_insert AFTER INSERT ON alert_acknowledgements
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('alert_acknowledgements', json_array(NEW.alert_key), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_alert_acknowledgements_update AFTER UPDATE ON alert_acknowledgements
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('alert_acknowledgements', json_array(NEW.alert_key), 'U', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;
CREATE TRIGGER sync_alert_acknowledgements_delete AFTER DELETE ON alert_acknowledgements
WHEN NOT EXISTS (SELECT 1 FROM sync_apply_guard)
BEGIN
  INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
  VALUES ('alert_acknowledgements', json_array(OLD.alert_key), 'D', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    (SELECT value FROM sync_state WHERE key = 'device_id'),
    (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (tbl, pk) DO UPDATE SET
    op = excluded.op, changed_at = excluded.changed_at, origin = excluded.origin, seq = excluded.seq;
END;


INSERT INTO inventory_categories (id, code, name, name_mr, kind, is_system, is_active, sort_order, created_at) VALUES
  ('01INVSEEDCATRAW00000000000', 'RAW', 'Raw materials', 'कच्चा माल', 'RAW_MATERIAL', 1, 1, 10, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDCATCOMP0000000000', 'COMP', 'Components', 'घटक', 'COMPONENT', 1, 1, 20, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDCATSUB00000000000', 'SUB', 'Subassemblies', 'उप-असेंब्ली', 'SUBASSEMBLY', 1, 1, 30, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDCATFG000000000000', 'FG', 'Finished machines', 'तयार मशीन', 'FINISHED_MACHINE', 1, 1, 40, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDCATCONS0000000000', 'CONS', 'Consumables', 'खर्च होणारे साहित्य', 'CONSUMABLE', 1, 1, 50, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDCATTOOL0000000000', 'TOOL', 'Tools', 'साधने', 'TOOL', 1, 1, 60, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDCATPACK0000000000', 'PACK', 'Packaging', 'पॅकिंग साहित्य', 'PACKAGING', 1, 1, 70, '2026-01-01T00:00:00.000Z');

INSERT INTO inventory_units (id, code, name, name_mr, allows_fraction, is_system, is_active, created_at) VALUES
  ('01INVSEEDUNITPCS0000000000', 'PCS', 'Pieces', 'नग', 0, 1, 1, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDUNITKG00000000000', 'KG', 'Kilograms', 'किलोग्रॅम', 1, 1, 1, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDUNITG000000000000', 'G', 'Grams', 'ग्रॅम', 1, 1, 1, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDUNITM000000000000', 'M', 'Metres', 'मीटर', 1, 1, 1, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDUNITMM00000000000', 'MM', 'Millimetres', 'मिलिमीटर', 1, 1, 1, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDUNITL000000000000', 'L', 'Litres', 'लिटर', 1, 1, 1, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDUNITML00000000000', 'ML', 'Millilitres', 'मिलिलिटर', 1, 1, 1, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDUNITSET0000000000', 'SET', 'Sets', 'संच', 0, 1, 1, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDUNITPAIR000000000', 'PAIR', 'Pairs', 'जोड्या', 0, 1, 1, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDUNITROLL000000000', 'ROLL', 'Rolls', 'गुंडाळ्या', 0, 1, 1, '2026-01-01T00:00:00.000Z'),
  ('01INVSEEDUNITSHEET00000000', 'SHEET', 'Sheets', 'पत्रे', 0, 1, 1, '2026-01-01T00:00:00.000Z');

INSERT INTO inventory_locations (id, code, name, is_active, created_at) VALUES
  ('01INVSEEDLOCMAIN0000000000', 'MAIN', 'Main store', 1, '2026-01-01T00:00:00.000Z');

INSERT INTO inventory_counters (name, next_value) VALUES
  ('MO', 1), ('PO', 1), ('PR', 1),
  ('SKU_RAW', 1), ('SKU_COMP', 1), ('SKU_SUB', 1), ('SKU_FG', 1),
  ('SKU_CONS', 1), ('SKU_TOOL', 1), ('SKU_PACK', 1), ('SKU_MISC', 1);
