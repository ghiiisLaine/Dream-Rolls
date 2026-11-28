export const POSTGRESQL_DDL_REFERENCE = `-- ============================================================================
-- DREAM ROLLS (STA. MESA, MANILA) — PRODUCTION POSTGRESQL DDL & TRIGGERS
-- Strict Integer Centavo Double-Entry Ledger + Dual-Pool FEFO Batch Inventory
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Chart of Accounts
CREATE TABLE accounts (
  code            VARCHAR(10) PRIMARY KEY,
  name            TEXT NOT NULL,
  type            TEXT NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense')),
  normal_balance  TEXT NOT NULL CHECK (normal_balance IN ('debit','credit'))
);

-- 2. Products & Combo Box Recipes (Prices & Unit Costs strictly in Integer Centavos)
CREATE TABLE products (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku                      VARCHAR(32) UNIQUE NOT NULL,
  name                     TEXT NOT NULL,
  category                 TEXT NOT NULL CHECK (category IN ('single_roll','combo_box')),
  retail_price_centavos    INTEGER NOT NULL CHECK (retail_price_centavos > 0),
  unit_cost_centavos       INTEGER NOT NULL CHECK (unit_cost_centavos >= 0),
  default_shelf_life_hours INTEGER NOT NULL DEFAULT 24 CHECK (default_shelf_life_hours > 0),
  is_active                BOOLEAN NOT NULL DEFAULT TRUE,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE combo_components (
  combo_product_id     UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  component_product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  required_qty         INTEGER NOT NULL CHECK (required_qty > 0),
  PRIMARY KEY (combo_product_id, component_product_id)
);

-- 3. Partitioned Daily Production Batches (Walk-In vs Online Pools + FEFO Shelf Life)
CREATE TABLE production_batches (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_code         VARCHAR(32) UNIQUE NOT NULL,
  product_id         UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  prepared_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at         TIMESTAMPTZ NOT NULL,
  initial_quantity   INTEGER NOT NULL CHECK (initial_quantity > 0),
  walk_in_allocated  INTEGER NOT NULL CHECK (walk_in_allocated >= 0),
  online_allocated   INTEGER NOT NULL CHECK (online_allocated >= 0),
  walk_in_remaining  INTEGER NOT NULL CHECK (walk_in_remaining >= 0),
  online_remaining   INTEGER NOT NULL CHECK (online_remaining >= 0),
  spoiled_quantity   INTEGER NOT NULL DEFAULT 0 CHECK (spoiled_quantity >= 0),
  unit_cost_centavos INTEGER NOT NULL CHECK (unit_cost_centavos >= 0),
  CHECK (walk_in_allocated + online_allocated = initial_quantity),
  CHECK (expires_at > prepared_at)
);

CREATE INDEX idx_batches_fefo_walkin
  ON production_batches (product_id, expires_at ASC)
  WHERE walk_in_remaining > 0;

-- 4. Dynamic Combo Auto-Lockout View (MIN remaining walk-in stock across components)
CREATE OR REPLACE VIEW v_effective_walkin_stock AS
WITH single_stock AS (
  SELECT
    p.id AS product_id,
    COALESCE(SUM(CASE WHEN b.expires_at > NOW() THEN b.walk_in_remaining ELSE 0 END), 0)::INTEGER AS walk_in_stock,
    COALESCE(SUM(CASE WHEN b.expires_at > NOW() THEN b.online_remaining ELSE 0 END), 0)::INTEGER AS online_stock
  FROM products p
  LEFT JOIN production_batches b ON b.product_id = p.id
  WHERE p.category = 'single_roll'
  GROUP BY p.id
)
SELECT product_id, walk_in_stock, online_stock FROM single_stock
UNION ALL
SELECT
  cc.combo_product_id AS product_id,
  MIN(FLOOR(ss.walk_in_stock / cc.required_qty))::INTEGER AS walk_in_stock,
  MIN(FLOOR(ss.online_stock / cc.required_qty))::INTEGER AS online_stock
FROM combo_components cc
JOIN single_stock ss ON ss.product_id = cc.component_product_id
GROUP BY cc.combo_product_id;

-- 5. Customers & 8-Stamp Digital Loyalty
CREATE TABLE customers (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mobile              CHAR(11) UNIQUE NOT NULL CHECK (mobile ~ '^09[0-9]{9}$'),
  name                TEXT NOT NULL,
  stamp_count         INTEGER NOT NULL DEFAULT 0 CHECK (stamp_count >= 0),
  lifetime_rolls      INTEGER NOT NULL DEFAULT 0,
  free_rolls_redeemed INTEGER NOT NULL DEFAULT 0,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Pre-Orders & Express Pickup Queue
CREATE TABLE preorders (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  qr_code             VARCHAR(32) UNIQUE NOT NULL,
  customer_name       TEXT NOT NULL,
  customer_mobile     CHAR(11) NOT NULL CHECK (customer_mobile ~ '^09[0-9]{9}$'),
  channel             TEXT NOT NULL CHECK (channel IN ('instagram_dm','facebook_dm','web_form')),
  payment_provider    TEXT NOT NULL CHECK (payment_provider IN ('gcash','maya')),
  payment_reference   VARCHAR(64) NOT NULL,
  total_centavos      INTEGER NOT NULL CHECK (total_centavos > 0),
  total_cost_centavos INTEGER NOT NULL CHECK (total_cost_centavos >= 0),
  items_json          JSONB NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('prepaid_pending_pickup','completed')),
  unearned_journal_id UUID NOT NULL,
  clearing_journal_id UUID,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  picked_up_at        TIMESTAMPTZ
);

-- 7. Immutable Double-Entry General Ledger (Integer Centavos Only)
CREATE TABLE journal_entries (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_number    VARCHAR(32) UNIQUE NOT NULL,
  event_type      TEXT NOT NULL,
  reference_code  VARCHAR(64) NOT NULL,
  description     TEXT NOT NULL,
  operator_name   TEXT NOT NULL,
  idempotency_key UUID UNIQUE NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE journal_lines (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  account_code     VARCHAR(10) NOT NULL REFERENCES accounts(code) ON DELETE RESTRICT,
  debit_centavos   BIGINT NOT NULL DEFAULT 0 CHECK (debit_centavos >= 0),
  credit_centavos  BIGINT NOT NULL DEFAULT 0 CHECK (credit_centavos >= 0),
  memo             TEXT NOT NULL,
  CHECK ((debit_centavos > 0 AND credit_centavos = 0) OR (credit_centavos > 0 AND debit_centavos = 0))
);

-- 8. Immutability Trigger (Zero Voids — Prohibit UPDATE / DELETE on Ledger)
CREATE OR REPLACE FUNCTION prevent_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Dream Rolls Ledger is immutable: % on % is prohibited. Post a formal adjusting entry instead.', TG_OP, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_immutable_journal_entries
  BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

CREATE TRIGGER trg_immutable_journal_lines
  BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

-- 9. Deferred Zero-Sum Double-Entry Balance Constraint Trigger
CREATE OR REPLACE FUNCTION enforce_balanced_journal()
RETURNS TRIGGER AS $$
DECLARE
  v_debits  BIGINT;
  v_credits BIGINT;
BEGIN
  SELECT COALESCE(SUM(debit_centavos), 0), COALESCE(SUM(credit_centavos), 0)
  INTO v_debits, v_credits
  FROM journal_lines
  WHERE journal_entry_id = NEW.journal_entry_id;

  IF v_debits = 0 OR v_debits <> v_credits THEN
    RAISE EXCEPTION 'Unbalanced double-entry journal %: debits=% centavos, credits=% centavos',
      NEW.journal_entry_id, v_debits, v_credits;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trg_enforce_balanced_journal
  AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION enforce_balanced_journal();
`;
