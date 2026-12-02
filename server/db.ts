import Database from 'better-sqlite3';
import crypto from 'crypto';
import path from 'path';
import type {
  Account,
  ComboComponent,
  Customer,
  FullBackupBundle,
  JournalEntry,
  JournalLine,
  OrderLineItem,
  PickupCompletePayload,
  PosSalePayload,
  PreOrder,
  PreOrderCreatePayload,
  Product,
  ProductionBatch,
  StockConflictDetail,
  StoreSnapshot,
  TrialBalance,
} from '../src/shared/types.ts';

const DB_PATH = process.env.VERCEL
  ? path.join('/tmp', 'dreamrolls.db')
  : path.resolve(process.cwd(), 'dreamrolls.db');

export const sqlite = new Database(DB_PATH);
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('foreign_keys = ON');

// In-process fast read cache invalidated immediately after every ACID commit
let cachedSnapshot: StoreSnapshot | null = null;

export function invalidateCache() {
  cachedSnapshot = null;
}

export class DomainError extends Error {
  statusCode: number;
  code: string;
  details?: unknown;

  constructor(message: string, statusCode = 400, code = 'BAD_REQUEST', details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function initSchema() {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense')),
      normal_balance TEXT NOT NULL CHECK (normal_balance IN ('debit','credit'))
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      sku TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('single_roll','combo_box')),
      retail_price_centavos INTEGER NOT NULL CHECK (retail_price_centavos > 0),
      unit_cost_centavos INTEGER NOT NULL CHECK (unit_cost_centavos >= 0),
      default_shelf_life_hours INTEGER NOT NULL DEFAULT 24 CHECK (default_shelf_life_hours > 0),
      image_url TEXT,
      visual_key TEXT NOT NULL,
      accent_color TEXT NOT NULL DEFAULT '#9E1B24',
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS combo_components (
      combo_product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      component_product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
      required_qty INTEGER NOT NULL CHECK (required_qty > 0),
      PRIMARY KEY (combo_product_id, component_product_id)
    );

    CREATE TABLE IF NOT EXISTS production_batches (
      id TEXT PRIMARY KEY,
      batch_code TEXT UNIQUE NOT NULL,
      product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
      prepared_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      initial_quantity INTEGER NOT NULL CHECK (initial_quantity > 0),
      walk_in_allocated INTEGER NOT NULL CHECK (walk_in_allocated >= 0),
      online_allocated INTEGER NOT NULL CHECK (online_allocated >= 0),
      walk_in_remaining INTEGER NOT NULL CHECK (walk_in_remaining >= 0),
      online_remaining INTEGER NOT NULL CHECK (online_remaining >= 0),
      spoiled_quantity INTEGER NOT NULL DEFAULT 0 CHECK (spoiled_quantity >= 0),
      unit_cost_centavos INTEGER NOT NULL CHECK (unit_cost_centavos >= 0),
      notes TEXT,
      CHECK (walk_in_allocated + online_allocated = initial_quantity)
    );

    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      mobile TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      stamp_count INTEGER NOT NULL DEFAULT 0 CHECK (stamp_count >= 0),
      lifetime_rolls INTEGER NOT NULL DEFAULT 0,
      free_rolls_redeemed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS journal_entries (
      id TEXT PRIMARY KEY,
      entry_number TEXT UNIQUE NOT NULL,
      event_type TEXT NOT NULL,
      reference_code TEXT NOT NULL,
      description TEXT NOT NULL,
      operator_name TEXT NOT NULL,
      idempotency_key TEXT UNIQUE NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS journal_lines (
      id TEXT PRIMARY KEY,
      journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
      account_code TEXT NOT NULL REFERENCES accounts(code) ON DELETE RESTRICT,
      debit_centavos INTEGER NOT NULL DEFAULT 0 CHECK (debit_centavos >= 0),
      credit_centavos INTEGER NOT NULL DEFAULT 0 CHECK (credit_centavos >= 0),
      memo TEXT NOT NULL,
      CHECK ((debit_centavos > 0 AND credit_centavos = 0) OR (credit_centavos > 0 AND debit_centavos = 0))
    );

    CREATE TABLE IF NOT EXISTS loyalty_events (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
      journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
      delta_stamps INTEGER NOT NULL,
      event_type TEXT NOT NULL CHECK (event_type IN ('earned','redeemed')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS preorders (
      id TEXT PRIMARY KEY,
      qr_code TEXT UNIQUE NOT NULL,
      customer_name TEXT NOT NULL,
      customer_mobile TEXT NOT NULL,
      channel TEXT NOT NULL CHECK (channel IN ('instagram_dm','facebook_dm','web_form')),
      payment_provider TEXT NOT NULL CHECK (payment_provider IN ('gcash','maya')),
      payment_reference TEXT NOT NULL,
      total_centavos INTEGER NOT NULL CHECK (total_centavos > 0),
      total_cost_centavos INTEGER NOT NULL CHECK (total_cost_centavos >= 0),
      items_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('prepaid_pending_pickup','completed')),
      unearned_journal_id TEXT NOT NULL REFERENCES journal_entries(id),
      clearing_journal_id TEXT REFERENCES journal_entries(id),
      created_at TEXT NOT NULL,
      picked_up_at TEXT,
      pickup_window TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS idempotency_receipts (
      idempotency_key TEXT PRIMARY KEY,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Immutability triggers: Zero Voids — prevent UPDATE or DELETE on posted journals
    CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_entries_upd
      BEFORE UPDATE ON journal_entries
      BEGIN
        SELECT RAISE(ABORT, 'Immutable Ledger: journal_entries cannot be updated.');
      END;

    CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_entries_del
      BEFORE DELETE ON journal_entries
      BEGIN
        SELECT RAISE(ABORT, 'Immutable Ledger: journal_entries cannot be deleted.');
      END;

    CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_lines_upd
      BEFORE UPDATE ON journal_lines
      BEGIN
        SELECT RAISE(ABORT, 'Immutable Ledger: journal_lines cannot be updated.');
      END;

    CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_lines_del
      BEFORE DELETE ON journal_lines
      BEGIN
        SELECT RAISE(ABORT, 'Immutable Ledger: journal_lines cannot be deleted.');
      END;
  `);
}

interface RawJournalLineInput {
  accountCode: string;
  debitCentavos: number;
  creditCentavos: number;
  memo: string;
}

function nextEntryNumber(): string {
  const row = sqlite.prepare('SELECT COUNT(*) AS cnt FROM journal_entries').get() as { cnt: number };
  return `JE-2026-${String(row.cnt + 1).padStart(4, '0')}`;
}

function writeBalancedJournal(params: {
  eventType: JournalEntry['eventType'];
  referenceCode: string;
  description: string;
  operatorName: string;
  idempotencyKey: string;
  lines: RawJournalLineInput[];
  createdAt?: string;
}): JournalEntry {
  const { eventType, referenceCode, description, operatorName, idempotencyKey, lines } = params;
  const createdAt = params.createdAt ?? new Date().toISOString();

  if (lines.length < 2) {
    throw new DomainError('Double-entry journal requires at least two lines.', 500, 'LEDGER_INTEGRITY_ERROR');
  }

  let totalDebits = 0;
  let totalCredits = 0;
  for (const l of lines) {
    if (!Number.isInteger(l.debitCentavos) || !Number.isInteger(l.creditCentavos)) {
      throw new DomainError('Monetary amounts must be strict integer centavos.', 500, 'CENTAVO_INTEGER_VIOLATION');
    }
    if (l.debitCentavos < 0 || l.creditCentavos < 0) {
      throw new DomainError('Negative debit or credit is prohibited.', 500, 'LEDGER_INTEGRITY_ERROR');
    }
    if ((l.debitCentavos > 0 && l.creditCentavos > 0) || (l.debitCentavos === 0 && l.creditCentavos === 0)) {
      throw new DomainError('Each journal line must have strictly a positive debit OR credit.', 500, 'LEDGER_INTEGRITY_ERROR');
    }
    totalDebits += l.debitCentavos;
    totalCredits += l.creditCentavos;
  }

  if (totalDebits !== totalCredits || totalDebits <= 0) {
    throw new DomainError(
      `Unbalanced double-entry journal aborted (Debits=${totalDebits}c, Credits=${totalCredits}c).`,
      500,
      'LEDGER_UNBALANCED'
    );
  }

  const entryId = crypto.randomUUID();
  const entryNumber = nextEntryNumber();

  sqlite
    .prepare(
      `INSERT INTO journal_entries (id, entry_number, event_type, reference_code, description, operator_name, idempotency_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(entryId, entryNumber, eventType, referenceCode, description, operatorName, idempotencyKey, createdAt);

  const insertLine = sqlite.prepare(
    `INSERT INTO journal_lines (id, journal_entry_id, account_code, debit_centavos, credit_centavos, memo)
     VALUES (?, ?, ?, ?, ?, ?)`
  );

  const accountNames = new Map<string, string>(
    (sqlite.prepare('SELECT code, name FROM accounts').all() as { code: string; name: string }[]).map((r) => [
      r.code,
      r.name,
    ])
  );

  const savedLines: JournalLine[] = [];
  for (const l of lines) {
    const lineId = crypto.randomUUID();
    insertLine.run(lineId, entryId, l.accountCode, l.debitCentavos, l.creditCentavos, l.memo);
    savedLines.push({
      id: lineId,
      journalEntryId: entryId,
      accountCode: l.accountCode,
      accountName: accountNames.get(l.accountCode) ?? l.accountCode,
      debitCentavos: l.debitCentavos,
      creditCentavos: l.creditCentavos,
      memo: l.memo,
    });
  }

  return {
    id: entryId,
    entryNumber,
    eventType,
    referenceCode,
    description,
    operatorName,
    idempotencyKey,
    createdAt,
    lines: savedLines,
  };
}

function seedIfEmpty() {
  const countRow = sqlite.prepare('SELECT COUNT(*) AS cnt FROM accounts').get() as { cnt: number };
  if (countRow.cnt > 0) return;

  const seedTx = sqlite.transaction(() => {
    const accountsSeed: [string, string, Account['type'], Account['normalBalance']][] = [
      ['1010', 'Cash Drawer — Sta. Mesa', 'asset', 'debit'],
      ['1020', 'GCash / Maya Clearing', 'asset', 'debit'],
      ['1200', 'Finished Goods Inventory', 'asset', 'debit'],
      ['2050', 'Unearned Revenue / Pre-Orders', 'liability', 'credit'],
      ['3010', 'Kitchen Production Clearing', 'equity', 'credit'],
      ['4010', 'Sales Revenue', 'revenue', 'credit'],
      ['5010', 'Cost of Goods Sold', 'expense', 'debit'],
      ['5020', 'Inventory Spoilage & Shrink Expense', 'expense', 'debit'],
      ['6020', 'Marketing & Promotional Expense', 'expense', 'debit'],
    ];
    const insertAcct = sqlite.prepare(
      'INSERT INTO accounts (code, name, type, normal_balance) VALUES (?, ?, ?, ?)'
    );
    for (const a of accountsSeed) insertAcct.run(...a);

    // Exact Dream Rolls Classic Crepe Rolls Menu (from Sta. Mesa menu board)
    const productsSeed: {
      id: string;
      sku: string;
      name: string;
      category: 'single_roll' | 'combo_box';
      retailPriceCentavos: number;
      unitCostCentavos: number;
      shelfHours: number;
      imageUrl: string | null;
      visualKey: string;
      accentColor: string;
    }[] = [
      {
        id: 'prod-mangoes-cream',
        sku: 'DR-MNG-CRM',
        name: 'Mangoes & Cream',
        category: 'single_roll',
        retailPriceCentavos: 29000,
        unitCostCentavos: 13200,
        shelfHours: 18,
        imageUrl: '/src/assets/images/roll_mangoes_cream_1795872782736.jpg',
        visualKey: 'mangoes_cream',
        accentColor: '#F59E0B',
      },
      {
        id: 'prod-oreos-cream',
        sku: 'DR-ORO-CRM',
        name: 'Oreos & Cream',
        category: 'single_roll',
        retailPriceCentavos: 29000,
        unitCostCentavos: 12400,
        shelfHours: 24,
        imageUrl: '/src/assets/images/roll_oreos_cream_1795872785870.jpg',
        visualKey: 'oreos_cream',
        accentColor: '#4A352C',
      },
      {
        id: 'prod-strawberries-cream',
        sku: 'DR-STB-CRM',
        name: 'Strawberries & Cream',
        category: 'single_roll',
        retailPriceCentavos: 29000,
        unitCostCentavos: 13800,
        shelfHours: 16,
        imageUrl: '/src/assets/images/roll_strawberries_cream_1795872784289.jpg',
        visualKey: 'strawberries_cream',
        accentColor: '#DC2626',
      },
      {
        id: 'prod-avocados-cream',
        sku: 'DR-AVC-CRM',
        name: 'Avocados & Cream',
        category: 'single_roll',
        retailPriceCentavos: 29000,
        unitCostCentavos: 13500,
        shelfHours: 14,
        imageUrl: '/src/assets/images/roll_avocados_cream_1795872785938.jpg',
        visualKey: 'avocados_cream',
        accentColor: '#65A30D',
      },
      {
        id: 'prod-ube-keso',
        sku: 'DR-UBE-KSO',
        name: 'Ube & Keso',
        category: 'single_roll',
        retailPriceCentavos: 29500,
        unitCostCentavos: 14000,
        shelfHours: 24,
        imageUrl: '/src/assets/images/roll_ube_keso_1795872786193.jpg',
        visualKey: 'ube_keso',
        accentColor: '#7C3AED',
      },
      {
        id: 'prod-blueberries-cream',
        sku: 'DR-BLB-CRM',
        name: 'Blueberries & Cream',
        category: 'single_roll',
        retailPriceCentavos: 29500,
        unitCostCentavos: 14200,
        shelfHours: 20,
        imageUrl: '/src/assets/images/roll_blueberries_cream_1795872787304.jpg',
        visualKey: 'blueberries_cream',
        accentColor: '#4B77BE',
      },
      {
        id: 'prod-mangoes-nutella',
        sku: 'DR-MNG-NTL',
        name: 'Mangoes & Nutella',
        category: 'single_roll',
        retailPriceCentavos: 29500,
        unitCostCentavos: 14400,
        shelfHours: 18,
        imageUrl: null,
        visualKey: 'mangoes_nutella',
        accentColor: '#B45309',
      },
      {
        id: 'prod-mangoes-biscoff',
        sku: 'DR-MNG-BSC',
        name: 'Mangoes & Biscoff',
        category: 'single_roll',
        retailPriceCentavos: 29500,
        unitCostCentavos: 14600,
        shelfHours: 18,
        imageUrl: null,
        visualKey: 'mangoes_biscoff',
        accentColor: '#C2610C',
      },
      {
        id: 'prod-strawberries-nutella',
        sku: 'DR-STB-NTL',
        name: 'Strawberries & Nutella',
        category: 'single_roll',
        retailPriceCentavos: 29500,
        unitCostCentavos: 14800,
        shelfHours: 16,
        imageUrl: null,
        visualKey: 'strawberries_nutella',
        accentColor: '#9E1B24',
      },
      {
        id: 'prod-bananas-nutella',
        sku: 'DR-BNN-NTL',
        name: 'Bananas & Nutella',
        category: 'single_roll',
        retailPriceCentavos: 29500,
        unitCostCentavos: 13600,
        shelfHours: 14,
        imageUrl: null,
        visualKey: 'bananas_nutella',
        accentColor: '#A16207',
      },
      {
        id: 'prod-bananas-biscoff',
        sku: 'DR-BNN-BSC',
        name: 'Bananas & Biscoff',
        category: 'single_roll',
        retailPriceCentavos: 29500,
        unitCostCentavos: 13800,
        shelfHours: 14,
        imageUrl: null,
        visualKey: 'bananas_biscoff',
        accentColor: '#B45309',
      },
      {
        id: 'prod-box-4',
        sku: 'DR-BOX-04',
        name: 'Box of 4 Classic Crepe Rolls',
        category: 'combo_box',
        retailPriceCentavos: 112000,
        unitCostCentavos: 53400,
        shelfHours: 16,
        imageUrl: null,
        visualKey: 'combo_box_4',
        accentColor: '#4B77BE',
      },
      {
        id: 'prod-box-6',
        sku: 'DR-BOX-06',
        name: 'Box of 6 Assorted Rolls',
        category: 'combo_box',
        retailPriceCentavos: 168000,
        unitCostCentavos: 81100,
        shelfHours: 14,
        imageUrl: null,
        visualKey: 'combo_box_6',
        accentColor: '#9E1B24',
      },
    ];

    const insertProd = sqlite.prepare(
      `INSERT INTO products (id, sku, name, category, retail_price_centavos, unit_cost_centavos, default_shelf_life_hours, image_url, visual_key, accent_color)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of productsSeed) {
      insertProd.run(
        p.id,
        p.sku,
        p.name,
        p.category,
        p.retailPriceCentavos,
        p.unitCostCentavos,
        p.shelfHours,
        p.imageUrl,
        p.visualKey,
        p.accentColor
      );
    }

    const insertComp = sqlite.prepare(
      'INSERT INTO combo_components (combo_product_id, component_product_id, required_qty) VALUES (?, ?, ?)'
    );
    // Box of 4 Classic Crepe Rolls
    for (const cid of [
      'prod-mangoes-cream',
      'prod-oreos-cream',
      'prod-strawberries-cream',
      'prod-ube-keso',
    ]) {
      insertComp.run('prod-box-4', cid, 1);
    }
    // Box of 6 Assorted Rolls (depends on all 6 flagship rolls — depleting Ube & Keso auto-locks BOTH boxes!)
    for (const cid of [
      'prod-mangoes-cream',
      'prod-oreos-cream',
      'prod-strawberries-cream',
      'prod-avocados-cream',
      'prod-ube-keso',
      'prod-blueberries-cream',
    ]) {
      insertComp.run('prod-box-6', cid, 1);
    }

    const now = Date.now();
    const hr = 3600 * 1000;
    const min = 60 * 1000;

    // Seed realistic daily chilled production batches (including 1 low-stock Ube, 1 expiring-soon Avocado, 1 expired Banana batch ready for spoilage write-off!)
    const batchesSeed: {
      code: string;
      productId: string;
      preparedAgoMs: number;
      expiresInMs: number;
      walkIn: number;
      online: number;
      cost: number;
      notes: string;
    }[] = [
      { code: 'BCH-AM-01', productId: 'prod-mangoes-cream', preparedAgoMs: 2 * hr, expiresInMs: 16 * hr, walkIn: 14, online: 10, cost: 13200, notes: 'Guimaras sweet mango morning batch' },
      { code: 'BCH-AM-02', productId: 'prod-oreos-cream', preparedAgoMs: 1.5 * hr, expiresInMs: 22 * hr, walkIn: 12, online: 8, cost: 12400, notes: 'Dark cocoa crepe shell batch' },
      { code: 'BCH-AM-03', productId: 'prod-strawberries-cream', preparedAgoMs: 2.5 * hr, expiresInMs: 13.5 * hr, walkIn: 10, online: 8, cost: 13800, notes: 'Baguio fresh strawberries batch' },
      { code: 'BCH-AM-04A', productId: 'prod-avocados-cream', preparedAgoMs: 12 * hr, expiresInMs: 1.8 * hr, walkIn: 4, online: 2, cost: 13500, notes: 'Early chiller tray — FEFO priority' },
      { code: 'BCH-AM-04B', productId: 'prod-avocados-cream', preparedAgoMs: 1 * hr, expiresInMs: 13 * hr, walkIn: 6, online: 4, cost: 13500, notes: 'Midday fresh avocado restock' },
      { code: 'BCH-AM-05', productId: 'prod-ube-keso', preparedAgoMs: 3 * hr, expiresInMs: 21 * hr, walkIn: 2, online: 6, cost: 14000, notes: 'Low walk-in counter allocation — test combo auto-lockout' },
      { code: 'BCH-AM-06', productId: 'prod-blueberries-cream', preparedAgoMs: 2 * hr, expiresInMs: 18 * hr, walkIn: 9, online: 5, cost: 14200, notes: 'Chilled blueberry compote swirl' },
      { code: 'BCH-AM-07', productId: 'prod-mangoes-nutella', preparedAgoMs: 2 * hr, expiresInMs: 16 * hr, walkIn: 8, online: 4, cost: 14400, notes: 'Hazelnut cream ribbon batch' },
      { code: 'BCH-AM-08', productId: 'prod-mangoes-biscoff', preparedAgoMs: 2 * hr, expiresInMs: 16 * hr, walkIn: 7, online: 5, cost: 14600, notes: 'Crushed Lotus Biscoff crumble' },
      { code: 'BCH-AM-09', productId: 'prod-strawberries-nutella', preparedAgoMs: 3 * hr, expiresInMs: 13 * hr, walkIn: 6, online: 4, cost: 14800, notes: 'Fresh strawberry hazelnut batch' },
      { code: 'BCH-OLD-10', productId: 'prod-bananas-nutella', preparedAgoMs: 16 * hr, expiresInMs: -55 * min, walkIn: 3, online: 0, cost: 13600, notes: 'Yesterday late tray — expired, awaiting spoilage write-off' },
      { code: 'BCH-AM-10', productId: 'prod-bananas-nutella', preparedAgoMs: 1 * hr, expiresInMs: 13 * hr, walkIn: 8, online: 4, cost: 13600, notes: 'Fresh Lakatan banana morning batch' },
      { code: 'BCH-AM-11', productId: 'prod-bananas-biscoff', preparedAgoMs: 1.5 * hr, expiresInMs: 12.5 * hr, walkIn: 7, online: 4, cost: 13800, notes: 'Banana & Biscoff cookie butter batch' },
    ];

    const insertBatch = sqlite.prepare(
      `INSERT INTO production_batches (
        id, batch_code, product_id, prepared_at, expires_at,
        initial_quantity, walk_in_allocated, online_allocated,
        walk_in_remaining, online_remaining, spoiled_quantity, unit_cost_centavos, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    );

    let openingInventoryCost = 0;
    for (const b of batchesSeed) {
      const totalQty = b.walkIn + b.online;
      openingInventoryCost += totalQty * b.cost;
      insertBatch.run(
        crypto.randomUUID(),
        b.code,
        b.productId,
        new Date(now - b.preparedAgoMs).toISOString(),
        new Date(now + b.expiresInMs).toISOString(),
        totalQty,
        b.walkIn,
        b.online,
        b.walkIn,
        b.online,
        b.cost,
        b.notes
      );
    }

    // Capitalize opening chilled production inventory into the ledger
    writeBalancedJournal({
      eventType: 'batch_production_capitalization',
      referenceCode: 'OPENING-STA-MESA',
      description: 'Opening daily chilled crepe roll production batches capitalized into Finished Goods Inventory',
      operatorName: 'Kitchen Lead — Sta. Mesa',
      idempotencyKey: 'seed-opening-inventory-2026',
      createdAt: new Date(now - 3 * hr).toISOString(),
      lines: [
        {
          accountCode: '1200',
          debitCentavos: openingInventoryCost,
          creditCentavos: 0,
          memo: 'Daily chilled crepe batches (walk-in + online pools)',
        },
        {
          accountCode: '3010',
          debitCentavos: 0,
          creditCentavos: openingInventoryCost,
          memo: 'Kitchen production capitalization clearing',
        },
      ],
    });

    // Seed Sta. Mesa regular customers (Mikaela has 8 stamps -> ready for immediate 1-click Free Roll Redemption!)
    const insertCust = sqlite.prepare(
      `INSERT INTO customers (id, mobile, name, stamp_count, lifetime_rolls, free_rolls_redeemed, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const seedTime = new Date(now - 24 * hr).toISOString();
    insertCust.run('cust-mikaela', '09171234567', 'Mikaela Santos', 8, 16, 1, seedTime, seedTime);
    insertCust.run('cust-paolo', '09189876543', 'Paolo Reyes', 5, 5, 0, seedTime, seedTime);
    insertCust.run('cust-camille', '09954442211', 'Camille Lim', 2, 10, 1, seedTime, seedTime);

    // Seed 3 Express Pickup Pre-Orders (IG DM, FB DM, Web Form) with proper Unearned Revenue journals
    const seedPreOrders: {
      qr: string;
      name: string;
      mobile: string;
      channel: PreOrder['channel'];
      provider: 'gcash' | 'maya';
      ref: string;
      window: string;
      items: OrderLineItem[];
      cost: number;
    }[] = [
      {
        qr: 'DR-2026-0101',
        name: 'Bianca Mendoza',
        mobile: '09175558812',
        channel: 'instagram_dm',
        provider: 'gcash',
        ref: 'GC-9048217341',
        window: '2:00 PM – 3:00 PM',
        items: [
          {
            productId: 'prod-mangoes-cream',
            sku: 'DR-MNG-CRM',
            name: 'Mangoes & Cream',
            quantity: 2,
            unitPriceCentavos: 29000,
            lineTotalCentavos: 58000,
          },
          {
            productId: 'prod-ube-keso',
            sku: 'DR-UBE-KSO',
            name: 'Ube & Keso',
            quantity: 1,
            unitPriceCentavos: 29500,
            lineTotalCentavos: 29500,
          },
        ],
        cost: 2 * 13200 + 14000,
      },
      {
        qr: 'DR-2026-0102',
        name: 'Jerome Villanueva',
        mobile: '09278813409',
        channel: 'facebook_dm',
        provider: 'maya',
        ref: 'MY-7731094822',
        window: '3:00 PM – 4:00 PM',
        items: [
          {
            productId: 'prod-box-4',
            sku: 'DR-BOX-04',
            name: 'Box of 4 Classic Crepe Rolls',
            quantity: 1,
            unitPriceCentavos: 112000,
            lineTotalCentavos: 112000,
          },
        ],
        cost: 53400,
      },
      {
        qr: 'DR-2026-0103',
        name: 'Tricia Soriano',
        mobile: '09193320184',
        channel: 'web_form',
        provider: 'gcash',
        ref: 'GC-5519082231',
        window: '4:00 PM – 5:00 PM',
        items: [
          {
            productId: 'prod-strawberries-cream',
            sku: 'DR-STB-CRM',
            name: 'Strawberries & Cream',
            quantity: 1,
            unitPriceCentavos: 29000,
            lineTotalCentavos: 29000,
          },
          {
            productId: 'prod-blueberries-cream',
            sku: 'DR-BLB-CRM',
            name: 'Blueberries & Cream',
            quantity: 1,
            unitPriceCentavos: 29500,
            lineTotalCentavos: 29500,
          },
        ],
        cost: 13800 + 14200,
      },
    ];

    const insertPre = sqlite.prepare(
      `INSERT INTO preorders (
        id, qr_code, customer_name, customer_mobile, channel,
        payment_provider, payment_reference, total_centavos, total_cost_centavos,
        items_json, status, unearned_journal_id, clearing_journal_id, created_at, picked_up_at, pickup_window
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepaid_pending_pickup', ?, NULL, ?, NULL, ?)`
    );

    seedPreOrders.forEach((po, idx) => {
      const totalCentavos = po.items.reduce((acc, i) => acc + i.lineTotalCentavos, 0);
      const createdAt = new Date(now - (2 - idx * 0.4) * hr).toISOString();
      const je = writeBalancedJournal({
        eventType: 'preorder_payment',
        referenceCode: po.qr,
        description: `Pre-paid online order (${po.channel}) from ${po.name} via ${po.provider.toUpperCase()} Ref ${po.ref}`,
        operatorName: 'Social Orders Desk',
        idempotencyKey: `seed-preorder-${po.qr}`,
        createdAt,
        lines: [
          {
            accountCode: '1020',
            debitCentavos: totalCentavos,
            creditCentavos: 0,
            memo: `${po.provider.toUpperCase()} clearing ref ${po.ref}`,
          },
          {
            accountCode: '2050',
            debitCentavos: 0,
            creditCentavos: totalCentavos,
            memo: `Unearned revenue liability for pickup ${po.qr}`,
          },
        ],
      });

      insertPre.run(
        crypto.randomUUID(),
        po.qr,
        po.name,
        po.mobile,
        po.channel,
        po.provider,
        po.ref,
        totalCentavos,
        po.cost,
        JSON.stringify(po.items),
        je.id,
        createdAt,
        po.window
      );
    });
  });

  seedTx();
}

initSchema();
seedIfEmpty();

// Helper: expand requested products (including combo boxes) into atomic single-roll component needs
function expandToSingleRolls(
  requested: { productId: string; quantity: number }[]
): {
  componentNeeds: Map<string, number>;
  productMap: Map<string, Product>;
} {
  const allProducts = getAllProducts();
  const productMap = new Map(allProducts.map((p) => [p.id, p]));
  const componentNeeds = new Map<string, number>();

  for (const item of requested) {
    const prod = productMap.get(item.productId);
    if (!prod || !prod.isActive) {
      throw new DomainError(`Product not found or inactive: ${item.productId}`, 404, 'PRODUCT_NOT_FOUND');
    }
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new DomainError(`Invalid quantity for ${prod.name}`, 400, 'INVALID_QUANTITY');
    }

    if (prod.category === 'single_roll') {
      componentNeeds.set(prod.id, (componentNeeds.get(prod.id) ?? 0) + item.quantity);
    } else {
      const comps = prod.components ?? [];
      if (comps.length === 0) {
        throw new DomainError(`Combo box ${prod.name} has no components configured.`, 400, 'INVALID_COMBO');
      }
      for (const c of comps) {
        componentNeeds.set(
          c.componentProductId,
          (componentNeeds.get(c.componentProductId) ?? 0) + c.requiredQty * item.quantity
        );
      }
    }
  }

  return { componentNeeds, productMap };
}

/**
 * FEFO Batch Deduction Engine inside an active ACID transaction.
 * Draws down oldest unexpired batches first. Throws 409 STOCK_CONFLICT with exact shortfall details if insufficient.
 */
function deductFefoStock(
  pool: 'walk_in' | 'online',
  componentNeeds: Map<string, number>,
  productMap: Map<string, Product>
): number {
  const nowIso = new Date().toISOString();
  const col = pool === 'walk_in' ? 'walk_in_remaining' : 'online_remaining';

  // Phase 1: Validate full availability across all components before mutating anything
  const conflicts: StockConflictDetail[] = [];
  for (const [productId, needed] of componentNeeds.entries()) {
    const row = sqlite
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN expires_at > ? THEN walk_in_remaining ELSE 0 END), 0) AS avail_walkin,
           COALESCE(SUM(CASE WHEN expires_at > ? THEN online_remaining ELSE 0 END), 0) AS avail_online
         FROM production_batches
         WHERE product_id = ?`
      )
      .get(nowIso, nowIso, productId) as { avail_walkin: number; avail_online: number };

    const avail = pool === 'walk_in' ? row.avail_walkin : row.avail_online;
    if (avail < needed) {
      const p = productMap.get(productId);
      conflicts.push({
        productId,
        sku: p?.sku ?? productId,
        name: p?.name ?? productId,
        requestedQty: needed,
        availableWalkIn: row.avail_walkin,
        availableOnline: row.avail_online,
      });
    }
  }

  if (conflicts.length > 0) {
    const summary = conflicts
      .map((c) => `${c.name} (need ${c.requestedQty}, ${pool === 'walk_in' ? c.availableWalkIn : c.availableOnline} left)`)
      .join('; ');
    throw new DomainError(
      `Insufficient unexpired ${pool === 'walk_in' ? 'walk-in counter' : 'online pre-order'} stock: ${summary}`,
      409,
      'STOCK_CONFLICT',
      conflicts
    );
  }

  // Phase 2: Deduct FEFO (earliest expires_at first) and accumulate exact unit cost in integer centavos
  let totalCostCentavos = 0;
  const updateBatchStmt = sqlite.prepare(
    `UPDATE production_batches SET ${col} = ${col} - ? WHERE id = ? AND ${col} >= ?`
  );

  for (const [productId, needed] of componentNeeds.entries()) {
    let remainingToDeduct = needed;
    const batches = sqlite
      .prepare(
        `SELECT id, ${col} AS qty, unit_cost_centavos
         FROM production_batches
         WHERE product_id = ? AND expires_at > ? AND ${col} > 0
         ORDER BY expires_at ASC, prepared_at ASC`
      )
      .all(productId, nowIso) as { id: string; qty: number; unit_cost_centavos: number }[];

    for (const batch of batches) {
      if (remainingToDeduct <= 0) break;
      const take = Math.min(batch.qty, remainingToDeduct);
      const info = updateBatchStmt.run(take, batch.id, take);
      if (info.changes !== 1) {
        throw new DomainError('Concurrent inventory contention detected. Please retry.', 409, 'STOCK_CONFLICT');
      }
      totalCostCentavos += take * batch.unit_cost_centavos;
      remainingToDeduct -= take;
    }

    if (remainingToDeduct > 0) {
      throw new DomainError('Inventory deduction shortfall during commit.', 409, 'STOCK_CONFLICT');
    }
  }

  return totalCostCentavos;
}

export function getAllProducts(): Product[] {
  const rows = sqlite.prepare('SELECT * FROM products WHERE is_active = 1 ORDER BY category DESC, rowid ASC').all() as any[];
  const compRows = sqlite.prepare('SELECT * FROM combo_components').all() as any[];
  const compMap = new Map<string, ComboComponent[]>();

  for (const c of compRows) {
    const arr = compMap.get(c.combo_product_id) ?? [];
    arr.push({
      comboProductId: c.combo_product_id,
      componentProductId: c.component_product_id,
      requiredQty: c.required_qty,
    });
    compMap.set(c.combo_product_id, arr);
  }

  return rows.map((r) => ({
    id: r.id,
    sku: r.sku,
    name: r.name,
    category: r.category,
    retailPriceCentavos: r.retail_price_centavos,
    unitCostCentavos: r.unit_cost_centavos,
    defaultShelfLifeHours: r.default_shelf_life_hours,
    imageUrl: r.image_url,
    visualKey: r.visual_key,
    accentColor: r.accent_color,
    isActive: Boolean(r.is_active),
    components: compMap.get(r.id),
  }));
}

export function getStoreSnapshot(): StoreSnapshot {
  if (cachedSnapshot) {
    return { ...cachedSnapshot, serverTime: new Date().toISOString() };
  }

  const products = getAllProducts();

  const batches = (
    sqlite.prepare('SELECT * FROM production_batches ORDER BY expires_at ASC').all() as any[]
  ).map<ProductionBatch>((b) => ({
    id: b.id,
    batchCode: b.batch_code,
    productId: b.product_id,
    preparedAt: b.prepared_at,
    expiresAt: b.expires_at,
    initialQuantity: b.initial_quantity,
    walkInAllocated: b.walk_in_allocated,
    onlineAllocated: b.online_allocated,
    walkInRemaining: b.walk_in_remaining,
    onlineRemaining: b.online_remaining,
    spoiledQuantity: b.spoiled_quantity,
    unitCostCentavos: b.unit_cost_centavos,
    notes: b.notes,
  }));

  const customers = (
    sqlite.prepare('SELECT * FROM customers ORDER BY updated_at DESC').all() as any[]
  ).map<Customer>((c) => ({
    id: c.id,
    mobile: c.mobile,
    name: c.name,
    stampCount: c.stamp_count,
    lifetimeRolls: c.lifetime_rolls,
    freeRollsRedeemed: c.free_rolls_redeemed,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
  }));

  const preorders = (
    sqlite.prepare('SELECT * FROM preorders ORDER BY CASE WHEN status = \'prepaid_pending_pickup\' THEN 0 ELSE 1 END, created_at DESC').all() as any[]
  ).map<PreOrder>((p) => ({
    id: p.id,
    qrCode: p.qr_code,
    customerName: p.customer_name,
    customerMobile: p.customer_mobile,
    channel: p.channel,
    paymentProvider: p.payment_provider,
    paymentReference: p.payment_reference,
    totalCentavos: p.total_centavos,
    totalCostCentavos: p.total_cost_centavos,
    items: JSON.parse(p.items_json),
    status: p.status,
    unearnedJournalId: p.unearned_journal_id,
    clearingJournalId: p.clearing_journal_id,
    createdAt: p.created_at,
    pickedUpAt: p.picked_up_at,
    pickupWindow: p.pickup_window,
  }));

  const rawAccounts = sqlite.prepare('SELECT * FROM accounts ORDER BY code ASC').all() as any[];
  const lineTotals = sqlite
    .prepare(
      `SELECT account_code, COALESCE(SUM(debit_centavos), 0) AS debits, COALESCE(SUM(credit_centavos), 0) AS credits
       FROM journal_lines
       GROUP BY account_code`
    )
    .all() as { account_code: string; debits: number; credits: number }[];

  const totalByAcct = new Map(lineTotals.map((r) => [r.account_code, r]));

  let grandDebits = 0;
  let grandCredits = 0;

  const accounts: Account[] = rawAccounts.map((a) => {
    const t = totalByAcct.get(a.code) ?? { debits: 0, credits: 0 };
    grandDebits += t.debits;
    grandCredits += t.credits;
    const balanceCentavos = a.normal_balance === 'debit' ? t.debits - t.credits : t.credits - t.debits;
    return {
      code: a.code,
      name: a.name,
      type: a.type,
      normalBalance: a.normal_balance,
      debitTotalCentavos: t.debits,
      creditTotalCentavos: t.credits,
      balanceCentavos,
    };
  });

  const trialBalance: TrialBalance = {
    totalDebitsCentavos: grandDebits,
    totalCreditsCentavos: grandCredits,
    varianceCentavos: grandDebits - grandCredits,
    isBalanced: grandDebits === grandCredits,
  };

  const entryRows = sqlite
    .prepare('SELECT * FROM journal_entries ORDER BY created_at DESC, rowid DESC LIMIT 120')
    .all() as any[];
  const allLineRows = sqlite
    .prepare(
      `SELECT jl.*, a.name AS account_name
       FROM journal_lines jl
       JOIN accounts a ON a.code = jl.account_code
       ORDER BY jl.rowid ASC`
    )
    .all() as any[];

  const linesByEntry = new Map<string, JournalLine[]>();
  for (const l of allLineRows) {
    const list = linesByEntry.get(l.journal_entry_id) ?? [];
    list.push({
      id: l.id,
      journalEntryId: l.journal_entry_id,
      accountCode: l.account_code,
      accountName: l.account_name,
      debitCentavos: l.debit_centavos,
      creditCentavos: l.credit_centavos,
      memo: l.memo,
    });
    linesByEntry.set(l.journal_entry_id, list);
  }

  const journals: JournalEntry[] = entryRows.map((e) => ({
    id: e.id,
    entryNumber: e.entry_number,
    eventType: e.event_type,
    referenceCode: e.reference_code,
    description: e.description,
    operatorName: e.operator_name,
    idempotencyKey: e.idempotency_key,
    createdAt: e.created_at,
    lines: linesByEntry.get(e.id) ?? [],
  }));

  cachedSnapshot = {
    products,
    batches,
    customers,
    preorders,
    accounts,
    journals,
    trialBalance,
    serverTime: new Date().toISOString(),
  };

  return cachedSnapshot;
}

// 1. Atomic POS Walk-In Sale + Loyalty 8-Stamp Redemption (Zero Voids Double-Entry)
export function executePosSale(payload: PosSalePayload) {
  const tx = sqlite.transaction(() => {
    // Idempotency guard for offline IndexedDB retries
    const existing = sqlite
      .prepare('SELECT response_json FROM idempotency_receipts WHERE idempotency_key = ?')
      .get(payload.idempotencyKey) as { response_json: string } | undefined;
    if (existing) {
      return JSON.parse(existing.response_json);
    }

    if (payload.items.length === 0 && !payload.redeemFreeRollProductId) {
      throw new DomainError('Cart is empty. Add at least one roll or redeem a loyalty roll.', 400, 'EMPTY_CART');
    }

    if ((payload.paymentMethod === 'gcash' || payload.paymentMethod === 'maya') && payload.items.length > 0) {
      if (!payload.paymentReference || payload.paymentReference.trim().length < 4) {
        throw new DomainError('GCash / Maya payment reference number is required.', 400, 'MISSING_PAYMENT_REF');
      }
    }

    // Expand paid items + optional free loyalty roll into atomic single-roll needs
    const expandedInputs = [...payload.items];
    if (payload.redeemFreeRollProductId) {
      expandedInputs.push({ productId: payload.redeemFreeRollProductId, quantity: 1 });
    }

    const { componentNeeds, productMap } = expandToSingleRolls(expandedInputs);

    // Validate free loyalty roll is a single crepe roll & customer has >= 8 stamps
    let customerRow: any = null;
    if (payload.customerMobile) {
      customerRow = sqlite.prepare('SELECT * FROM customers WHERE mobile = ?').get(payload.customerMobile);
      if (!customerRow) {
        const nowIso = new Date().toISOString();
        const newCustId = crypto.randomUUID();
        sqlite
          .prepare(
            `INSERT INTO customers (id, mobile, name, stamp_count, lifetime_rolls, free_rolls_redeemed, created_at, updated_at)
             VALUES (?, ?, ?, 0, 0, 0, ?, ?)`
          )
          .run(newCustId, payload.customerMobile, payload.customerName?.trim() || 'Walk-in Guest', nowIso, nowIso);
        customerRow = sqlite.prepare('SELECT * FROM customers WHERE id = ?').get(newCustId);
      }
    }

    let freeRollProd: Product | null = null;
    if (payload.redeemFreeRollProductId) {
      if (!customerRow) {
        throw new DomainError('Enter an 11-digit customer mobile number to redeem a free loyalty roll.', 400, 'MISSING_LOYALTY_MOBILE');
      }
      if (customerRow.stamp_count < 8) {
        throw new DomainError(
          `Customer has ${customerRow.stamp_count}/8 stamps — 8 stamps required for a free roll.`,
          400,
          'INSUFFICIENT_STAMPS'
        );
      }
      const p = productMap.get(payload.redeemFreeRollProductId);
      if (!p || p.category !== 'single_roll') {
        throw new DomainError('Loyalty free reward must be a single crepe roll flavor.', 400, 'INVALID_REWARD_SKU');
      }
      freeRollProd = p;
    }

    // Deduct walk-in FEFO stock atomically (throws 409 STOCK_CONFLICT if depleted)
    const totalCogsCentavos = deductFefoStock('walk_in', componentNeeds, productMap);

    // Compute exact integer centavos
    let paidTotalCentavos = 0;
    let earnedStamps = 0;
    const receiptItems: OrderLineItem[] = [];

    for (const item of payload.items) {
      const p = productMap.get(item.productId)!;
      const lineTotal = p.retailPriceCentavos * item.quantity;
      paidTotalCentavos += lineTotal;
      receiptItems.push({
        productId: p.id,
        sku: p.sku,
        name: p.name,
        quantity: item.quantity,
        unitPriceCentavos: p.retailPriceCentavos,
        lineTotalCentavos: lineTotal,
      });

      // Count physical single crepe rolls toward "Buy 8 Rolls, Get 1 Free"
      if (p.category === 'single_roll') {
        earnedStamps += item.quantity;
      } else {
        const rollsPerCombo = (p.components ?? []).reduce((s, c) => s + c.requiredQty, 0);
        earnedStamps += rollsPerCombo * item.quantity;
      }
    }

    const freeRollRetailCentavos = freeRollProd ? freeRollProd.retailPriceCentavos : 0;
    if (freeRollProd) {
      receiptItems.push({
        productId: freeRollProd.id,
        sku: freeRollProd.sku,
        name: `${freeRollProd.name} (Loyalty Reward)`,
        quantity: 1,
        unitPriceCentavos: freeRollProd.retailPriceCentavos,
        lineTotalCentavos: 0,
        isFreeLoyalty: true,
      });
    }

    // Build strict balanced double-entry journal lines
    const lines: RawJournalLineInput[] = [];
    const receiptCode = `POS-${Date.now().toString().slice(-6)}`;

    if (paidTotalCentavos > 0) {
      const clearingAcct = payload.paymentMethod === 'cash' ? '1010' : '1020';
      lines.push({
        accountCode: clearingAcct,
        debitCentavos: paidTotalCentavos,
        creditCentavos: 0,
        memo:
          payload.paymentMethod === 'cash'
            ? `Walk-in cash tender (${receiptCode})`
            : `${payload.paymentMethod.toUpperCase()} Ref ${payload.paymentReference?.trim()}`,
      });
      lines.push({
        accountCode: '4010',
        debitCentavos: 0,
        creditCentavos: paidTotalCentavos,
        memo: `Counter walk-in crepe roll sales (${receiptCode})`,
      });
    }

    // Zero-Void Loyalty Accounting: Debit 6020 Marketing & Promotional Expense / Credit 4010 Sales Revenue
    if (freeRollProd && freeRollRetailCentavos > 0) {
      lines.push({
        accountCode: '6020',
        debitCentavos: freeRollRetailCentavos,
        creditCentavos: 0,
        memo: `Buy 8 Get 1 Free loyalty redemption — ${freeRollProd.name} (${payload.customerMobile})`,
      });
      lines.push({
        accountCode: '4010',
        debitCentavos: 0,
        creditCentavos: freeRollRetailCentavos,
        memo: `Gross revenue recognition for loyalty free roll (${freeRollProd.sku})`,
      });
    }

    // Simultaneous COGS recognition at FEFO unit production cost for ALL rolls dispensed (paid + free)
    if (totalCogsCentavos > 0) {
      lines.push({
        accountCode: '5010',
        debitCentavos: totalCogsCentavos,
        creditCentavos: 0,
        memo: `FEFO Cost of Goods Sold (${receiptCode})`,
      });
      lines.push({
        accountCode: '1200',
        debitCentavos: 0,
        creditCentavos: totalCogsCentavos,
        memo: `Finished Goods Inventory draw-down (${receiptCode})`,
      });
    }

    const journal = writeBalancedJournal({
      eventType: freeRollProd && paidTotalCentavos === 0 ? 'pos_loyalty_redemption' : 'pos_walkin_sale',
      referenceCode: receiptCode,
      description: freeRollProd
        ? `Walk-in POS ${receiptCode} (${payload.paymentMethod.toUpperCase()}) + 8-Stamp Free Roll Redemption (${freeRollProd.name})`
        : `Walk-in POS ${receiptCode} via ${payload.paymentMethod.toUpperCase()}`,
      operatorName: payload.operatorName || 'Counter Staff',
      idempotencyKey: payload.idempotencyKey,
      lines,
    });

    // Update customer loyalty stamps atomically
    let updatedCustomer: Customer | null = null;
    if (customerRow) {
      const nowIso = new Date().toISOString();
      const stampDelta = earnedStamps - (freeRollProd ? 8 : 0);
      const newStampCount = customerRow.stamp_count + stampDelta;
      const newLifetime = customerRow.lifetime_rolls + earnedStamps + (freeRollProd ? 1 : 0);
      const newRedeemed = customerRow.free_rolls_redeemed + (freeRollProd ? 1 : 0);

      sqlite
        .prepare(
          `UPDATE customers
           SET stamp_count = ?, lifetime_rolls = ?, free_rolls_redeemed = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(newStampCount, newLifetime, newRedeemed, nowIso, customerRow.id);

      if (freeRollProd) {
        sqlite
          .prepare(
            `INSERT INTO loyalty_events (id, customer_id, journal_entry_id, delta_stamps, event_type, created_at)
             VALUES (?, ?, ?, -8, 'redeemed', ?)`
          )
          .run(crypto.randomUUID(), customerRow.id, journal.id, nowIso);
      }
      if (earnedStamps > 0) {
        sqlite
          .prepare(
            `INSERT INTO loyalty_events (id, customer_id, journal_entry_id, delta_stamps, event_type, created_at)
             VALUES (?, ?, ?, ?, 'earned', ?)`
          )
          .run(crypto.randomUUID(), customerRow.id, journal.id, earnedStamps, nowIso);
      }

      updatedCustomer = {
        id: customerRow.id,
        mobile: customerRow.mobile,
        name: customerRow.name,
        stampCount: newStampCount,
        lifetimeRolls: newLifetime,
        freeRollsRedeemed: newRedeemed,
        createdAt: customerRow.created_at,
        updatedAt: nowIso,
      };
    }

    const result = {
      receiptCode,
      paidTotalCentavos,
      freeRollRetailCentavos,
      totalCogsCentavos,
      items: receiptItems,
      journal,
      customer: updatedCustomer,
    };

    sqlite
      .prepare('INSERT INTO idempotency_receipts (idempotency_key, response_json, created_at) VALUES (?, ?, ?)')
      .run(payload.idempotencyKey, JSON.stringify(result), new Date().toISOString());

    return result;
  });

  const out = tx();
  invalidateCache();
  return out;
}

// 2. Online Pre-Order Intake (Reserves online_preorder_stock & records Unearned Revenue Liability)
export function createPreOrder(payload: PreOrderCreatePayload) {
  const tx = sqlite.transaction(() => {
    const existing = sqlite
      .prepare('SELECT response_json FROM idempotency_receipts WHERE idempotency_key = ?')
      .get(payload.idempotencyKey) as { response_json: string } | undefined;
    if (existing) {
      return JSON.parse(existing.response_json);
    }

    if (payload.items.length === 0) {
      throw new DomainError('Select at least one crepe roll or combo for the pre-order.', 400, 'EMPTY_PREORDER');
    }

    const { componentNeeds, productMap } = expandToSingleRolls(payload.items);
    const totalCostCentavos = deductFefoStock('online', componentNeeds, productMap);

    let totalCentavos = 0;
    const orderItems: OrderLineItem[] = payload.items.map((i) => {
      const p = productMap.get(i.productId)!;
      const lineTotal = p.retailPriceCentavos * i.quantity;
      totalCentavos += lineTotal;
      return {
        productId: p.id,
        sku: p.sku,
        name: p.name,
        quantity: i.quantity,
        unitPriceCentavos: p.retailPriceCentavos,
        lineTotalCentavos: lineTotal,
      };
    });

    const cntRow = sqlite.prepare('SELECT COUNT(*) AS cnt FROM preorders').get() as { cnt: number };
    const qrCode = `DR-2026-${String(cntRow.cnt + 101).padStart(4, '0')}`;
    const nowIso = new Date().toISOString();

    const journal = writeBalancedJournal({
      eventType: 'preorder_payment',
      referenceCode: qrCode,
      description: `Pre-paid ${payload.channel.replace('_', ' ')} order from ${payload.customerName} (${payload.customerMobile}) via ${payload.paymentProvider.toUpperCase()} Ref ${payload.paymentReference}`,
      operatorName: payload.operatorName || 'Social Orders Desk',
      idempotencyKey: payload.idempotencyKey,
      createdAt: nowIso,
      lines: [
        {
          accountCode: '1020',
          debitCentavos: totalCentavos,
          creditCentavos: 0,
          memo: `${payload.paymentProvider.toUpperCase()} clearing ref ${payload.paymentReference}`,
        },
        {
          accountCode: '2050',
          debitCentavos: 0,
          creditCentavos: totalCentavos,
          memo: `Unearned revenue liability for pickup ${qrCode}`,
        },
      ],
    });

    const preorderId = crypto.randomUUID();
    sqlite
      .prepare(
        `INSERT INTO preorders (
          id, qr_code, customer_name, customer_mobile, channel,
          payment_provider, payment_reference, total_centavos, total_cost_centavos,
          items_json, status, unearned_journal_id, clearing_journal_id, created_at, picked_up_at, pickup_window
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepaid_pending_pickup', ?, NULL, ?, NULL, ?)`
      )
      .run(
        preorderId,
        qrCode,
        payload.customerName.trim(),
        payload.customerMobile.trim(),
        payload.channel,
        payload.paymentProvider,
        payload.paymentReference.trim(),
        totalCentavos,
        totalCostCentavos,
        JSON.stringify(orderItems),
        journal.id,
        nowIso,
        payload.pickupWindow.trim() || 'Same Day Chilled Pickup'
      );

    const result = { preorderId, qrCode, totalCentavos, journal };
    sqlite
      .prepare('INSERT INTO idempotency_receipts (idempotency_key, response_json, created_at) VALUES (?, ?, ?)')
      .run(payload.idempotencyKey, JSON.stringify(result), nowIso);

    return result;
  });

  const out = tx();
  invalidateCache();
  return out;
}

// 3. Express Pickup Finalization (Clears 2050 Unearned Revenue -> 4010 Sales Revenue + COGS)
export function completePreOrderPickup(payload: PickupCompletePayload) {
  const tx = sqlite.transaction(() => {
    const existing = sqlite
      .prepare('SELECT response_json FROM idempotency_receipts WHERE idempotency_key = ?')
      .get(payload.idempotencyKey) as { response_json: string } | undefined;
    if (existing) {
      return JSON.parse(existing.response_json);
    }

    const po = sqlite.prepare('SELECT * FROM preorders WHERE id = ?').get(payload.preorderId) as any;
    if (!po) {
      throw new DomainError('Pre-order not found.', 404, 'PREORDER_NOT_FOUND');
    }
    if (po.status === 'completed') {
      throw new DomainError(`Order ${po.qr_code} was already picked up and cleared.`, 409, 'ALREADY_PICKED_UP');
    }

    if (
      payload.verifiedReference &&
      payload.verifiedReference.trim().toUpperCase() !== po.payment_reference.trim().toUpperCase()
    ) {
      throw new DomainError(
        `Payment reference mismatch. Expected ${po.payment_reference}.`,
        400,
        'PAYMENT_REF_MISMATCH'
      );
    }

    const nowIso = new Date().toISOString();
    const lines: RawJournalLineInput[] = [
      {
        accountCode: '2050',
        debitCentavos: po.total_centavos,
        creditCentavos: 0,
        memo: `Clear unearned revenue liability on counter handoff (${po.qr_code})`,
      },
      {
        accountCode: '4010',
        debitCentavos: 0,
        creditCentavos: po.total_centavos,
        memo: `Realized sales revenue on pickup (${po.qr_code})`,
      },
    ];

    if (po.total_cost_centavos > 0) {
      lines.push({
        accountCode: '5010',
        debitCentavos: po.total_cost_centavos,
        creditCentavos: 0,
        memo: `COGS recognition for picked-up pre-order (${po.qr_code})`,
      });
      lines.push({
        accountCode: '1200',
        debitCentavos: 0,
        creditCentavos: po.total_cost_centavos,
        memo: `Finished Goods Inventory release (${po.qr_code})`,
      });
    }

    const journal = writeBalancedJournal({
      eventType: 'preorder_pickup_clearing',
      referenceCode: po.qr_code,
      description: `Express Pickup completed for ${po.customer_name} (${po.qr_code}) — cleared Unearned Revenue to Sales`,
      operatorName: payload.operatorName || 'Counter Staff',
      idempotencyKey: payload.idempotencyKey,
      createdAt: nowIso,
      lines,
    });

    sqlite
      .prepare(
        `UPDATE preorders SET status = 'completed', clearing_journal_id = ?, picked_up_at = ? WHERE id = ?`
      )
      .run(journal.id, nowIso, po.id);

    const result = { preorderId: po.id, qrCode: po.qr_code, journal };
    sqlite
      .prepare('INSERT INTO idempotency_receipts (idempotency_key, response_json, created_at) VALUES (?, ?, ?)')
      .run(payload.idempotencyKey, JSON.stringify(result), nowIso);

    return result;
  });

  const out = tx();
  invalidateCache();
  return out;
}

// 4. Create New Chilled Production Batch & Partition between Walk-In and Online Pools
export function createProductionBatch(input: {
  productId: string;
  walkInAllocated: number;
  onlineAllocated: number;
  shelfLifeHours: number;
  unitCostCentavos?: number;
  notes?: string;
  operatorName: string;
}) {
  const tx = sqlite.transaction(() => {
    const prod = sqlite.prepare('SELECT * FROM products WHERE id = ?').get(input.productId) as any;
    if (!prod || prod.category !== 'single_roll') {
      throw new DomainError('Batches can only be allocated to single crepe roll SKUs.', 400, 'INVALID_BATCH_SKU');
    }
    const totalQty = input.walkInAllocated + input.onlineAllocated;
    if (totalQty <= 0) {
      throw new DomainError('Total batch quantity must be greater than zero.', 400, 'INVALID_QUANTITY');
    }

    const unitCost = input.unitCostCentavos ?? prod.unit_cost_centavos;
    const now = Date.now();
    const preparedAt = new Date(now).toISOString();
    const expiresAt = new Date(now + input.shelfLifeHours * 3600 * 1000).toISOString();
    const cnt = (sqlite.prepare('SELECT COUNT(*) AS c FROM production_batches').get() as { c: number }).c;
    const batchCode = `BCH-${new Date().toISOString().slice(5, 10).replace('-', '')}-${String(cnt + 1).padStart(2, '0')}`;
    const id = crypto.randomUUID();

    sqlite
      .prepare(
        `INSERT INTO production_batches (
          id, batch_code, product_id, prepared_at, expires_at,
          initial_quantity, walk_in_allocated, online_allocated,
          walk_in_remaining, online_remaining, spoiled_quantity, unit_cost_centavos, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        id,
        batchCode,
        prod.id,
        preparedAt,
        expiresAt,
        totalQty,
        input.walkInAllocated,
        input.onlineAllocated,
        input.walkInAllocated,
        input.onlineAllocated,
        unitCost,
        input.notes?.trim() || null
      );

    const totalCost = totalQty * unitCost;
    const journal = writeBalancedJournal({
      eventType: 'batch_production_capitalization',
      referenceCode: batchCode,
      description: `Allocated chilled batch ${batchCode} (${prod.name}: ${input.walkInAllocated} walk-in / ${input.onlineAllocated} online)`,
      operatorName: input.operatorName || 'Kitchen Lead',
      idempotencyKey: `batch-${id}`,
      createdAt: preparedAt,
      lines: [
        {
          accountCode: '1200',
          debitCentavos: totalCost,
          creditCentavos: 0,
          memo: `Chilled production batch ${batchCode} (${totalQty} rolls @ ${unitCost}c)`,
        },
        {
          accountCode: '3010',
          debitCentavos: 0,
          creditCentavos: totalCost,
          memo: `Kitchen production clearing (${batchCode})`,
        },
      ],
    });

    return { id, batchCode, journal };
  });

  const out = tx();
  invalidateCache();
  return out;
}

// 5. Reallocate Unexpired Units Between Walk-In & Online Pools
export function reallocateBatchPool(input: {
  batchId: string;
  direction: 'online_to_walkin' | 'walkin_to_online';
  quantity: number;
}) {
  const tx = sqlite.transaction(() => {
    const batch = sqlite.prepare('SELECT * FROM production_batches WHERE id = ?').get(input.batchId) as any;
    if (!batch) throw new DomainError('Batch not found.', 404, 'BATCH_NOT_FOUND');
    if (new Date(batch.expires_at).getTime() <= Date.now()) {
      throw new DomainError('Expired batches cannot be reallocated for sale. Dispose via Shelf Life Monitor.', 400, 'BATCH_EXPIRED');
    }
    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new DomainError('Transfer quantity must be a positive integer.', 400, 'INVALID_QUANTITY');
    }

    if (input.direction === 'online_to_walkin') {
      if (batch.online_remaining < input.quantity) {
        throw new DomainError(`Only ${batch.online_remaining} units left in online pool.`, 409, 'INSUFFICIENT_POOL');
      }
      sqlite
        .prepare(
          `UPDATE production_batches
           SET online_remaining = online_remaining - ?,
               walk_in_remaining = walk_in_remaining + ?,
               online_allocated = MAX(0, online_allocated - ?),
               walk_in_allocated = walk_in_allocated + ?
           WHERE id = ?`
        )
        .run(input.quantity, input.quantity, input.quantity, input.quantity, batch.id);
    } else {
      if (batch.walk_in_remaining < input.quantity) {
        throw new DomainError(`Only ${batch.walk_in_remaining} units left in walk-in pool.`, 409, 'INSUFFICIENT_POOL');
      }
      sqlite
        .prepare(
          `UPDATE production_batches
           SET walk_in_remaining = walk_in_remaining - ?,
               online_remaining = online_remaining + ?,
               walk_in_allocated = MAX(0, walk_in_allocated - ?),
               online_allocated = online_allocated + ?
           WHERE id = ?`
        )
        .run(input.quantity, input.quantity, input.quantity, input.quantity, batch.id);
    }

    return { ok: true, batchId: batch.id };
  });

  const out = tx();
  invalidateCache();
  return out;
}

// Convenience helper for Conflict Resolver: move N units of a SKU from online -> walk-in across unexpired batches
export function reallocateSkuOnlineToWalkIn(productId: string, quantity: number) {
  const tx = sqlite.transaction(() => {
    const nowIso = new Date().toISOString();
    const batches = sqlite
      .prepare(
        `SELECT id, online_remaining FROM production_batches
         WHERE product_id = ? AND expires_at > ? AND online_remaining > 0
         ORDER BY expires_at ASC`
      )
      .all(productId, nowIso) as { id: string; online_remaining: number }[];

    const totalAvail = batches.reduce((s, b) => s + b.online_remaining, 0);
    if (totalAvail < quantity) {
      throw new DomainError(`Only ${totalAvail} online units available to reallocate.`, 409, 'INSUFFICIENT_ONLINE_POOL');
    }

    let rem = quantity;
    for (const b of batches) {
      if (rem <= 0) break;
      const move = Math.min(b.online_remaining, rem);
      sqlite
        .prepare(
          `UPDATE production_batches
           SET online_remaining = online_remaining - ?,
               walk_in_remaining = walk_in_remaining + ?,
               online_allocated = MAX(0, online_allocated - ?),
               walk_in_allocated = walk_in_allocated + ?
           WHERE id = ?`
        )
        .run(move, move, move, move, b.id);
      rem -= move;
    }

    return { moved: quantity };
  });

  const out = tx();
  invalidateCache();
  return out;
}

// 6. Shelf-Life Spoilage & Write-Off Disposal (Zero Voids — formal 5020 / 1200 journal)
export function disposeBatchSpoilage(input: {
  batchId: string;
  pool: 'all' | 'walk_in' | 'online';
  reason: string;
  operatorName: string;
}) {
  const tx = sqlite.transaction(() => {
    const batch = sqlite.prepare('SELECT * FROM production_batches WHERE id = ?').get(input.batchId) as any;
    if (!batch) throw new DomainError('Batch not found.', 404, 'BATCH_NOT_FOUND');

    const prod = sqlite.prepare('SELECT name, sku FROM products WHERE id = ?').get(batch.product_id) as {
      name: string;
      sku: string;
    };

    const removeWalkIn = input.pool === 'online' ? 0 : batch.walk_in_remaining;
    const removeOnline = input.pool === 'walk_in' ? 0 : batch.online_remaining;
    const disposedUnits = removeWalkIn + removeOnline;

    if (disposedUnits <= 0) {
      throw new DomainError('No remaining units in selected pool to dispose.', 400, 'NOTHING_TO_DISPOSE');
    }

    sqlite
      .prepare(
        `UPDATE production_batches
         SET walk_in_remaining = walk_in_remaining - ?,
             online_remaining = online_remaining - ?,
             spoiled_quantity = spoiled_quantity + ?
         WHERE id = ?`
      )
      .run(removeWalkIn, removeOnline, disposedUnits, batch.id);

    const writeOffCentavos = disposedUnits * batch.unit_cost_centavos;
    const journal = writeBalancedJournal({
      eventType: 'spoilage_writeoff',
      referenceCode: `SPL-${batch.batch_code}`,
      description: `Shelf-life spoilage disposal for ${batch.batch_code} (${prod.name}, ${disposedUnits} rolls): ${input.reason}`,
      operatorName: input.operatorName || 'Kitchen Lead',
      idempotencyKey: `spoilage-${batch.id}-${Date.now()}`,
      lines: [
        {
          accountCode: '5020',
          debitCentavos: writeOffCentavos,
          creditCentavos: 0,
          memo: `Spoilage & shrink expense (${disposedUnits}× ${prod.sku} @ ${batch.unit_cost_centavos}c)`,
        },
        {
          accountCode: '1200',
          debitCentavos: 0,
          creditCentavos: writeOffCentavos,
          memo: `Finished Goods Inventory write-off (${batch.batch_code})`,
        },
      ],
    });

    return { disposedUnits, writeOffCentavos, journal };
  });

  const out = tx();
  invalidateCache();
  return out;
}

// 7. Custom SKU & Combo Box Editor
export function createCustomProduct(input: {
  sku: string;
  name: string;
  category: 'single_roll' | 'combo_box';
  retailPriceCentavos: number;
  unitCostCentavos: number;
  defaultShelfLifeHours: number;
  accentColor: string;
  imageUrl?: string | null;
  components?: { componentProductId: string; requiredQty: number }[];
}) {
  const tx = sqlite.transaction(() => {
    const cleanSku = input.sku.trim().toUpperCase();
    const existing = sqlite.prepare('SELECT id FROM products WHERE sku = ?').get(cleanSku);
    if (existing) {
      throw new DomainError(`SKU ${cleanSku} already exists.`, 409, 'DUPLICATE_SKU');
    }

    const id = `prod-custom-${crypto.randomUUID().slice(0, 8)}`;
    let computedCost = input.unitCostCentavos;

    if (input.category === 'combo_box') {
      if (!input.components || input.components.length === 0) {
        throw new DomainError('Combo box must include at least one single crepe roll component.', 400, 'MISSING_COMPONENTS');
      }
      computedCost = 0;
      for (const c of input.components) {
        const comp = sqlite.prepare('SELECT unit_cost_centavos, category FROM products WHERE id = ?').get(c.componentProductId) as any;
        if (!comp || comp.category !== 'single_roll') {
          throw new DomainError('Combo components must be valid single crepe rolls.', 400, 'INVALID_COMPONENT');
        }
        computedCost += comp.unit_cost_centavos * c.requiredQty;
      }
    }

    sqlite
      .prepare(
        `INSERT INTO products (id, sku, name, category, retail_price_centavos, unit_cost_centavos, default_shelf_life_hours, image_url, visual_key, accent_color)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        cleanSku,
        input.name.trim(),
        input.category,
        input.retailPriceCentavos,
        computedCost,
        input.defaultShelfLifeHours,
        input.imageUrl ?? null,
        input.category === 'combo_box' ? 'combo_box_custom' : 'custom_roll',
        input.accentColor || '#9E1B24'
      );

    if (input.category === 'combo_box' && input.components) {
      const ins = sqlite.prepare(
        'INSERT INTO combo_components (combo_product_id, component_product_id, required_qty) VALUES (?, ?, ?)'
      );
      for (const c of input.components) {
        ins.run(id, c.componentProductId, c.requiredQty);
      }
    }

    return { id, sku: cleanSku };
  });

  const out = tx();
  invalidateCache();
  return out;
}

// 7b. Update Existing Menu Product (Name, Retail Price, Unit Cost, Shelf Life, Photo, Combo Components)
export function updateProduct(
  productId: string,
  input: {
    name?: string;
    retailPriceCentavos?: number;
    unitCostCentavos?: number;
    defaultShelfLifeHours?: number;
    accentColor?: string;
    imageUrl?: string | null;
    components?: { componentProductId: string; requiredQty: number }[];
  }
) {
  const tx = sqlite.transaction(() => {
    const existing = sqlite.prepare('SELECT * FROM products WHERE id = ? AND is_active = 1').get(productId) as any;
    if (!existing) {
      throw new DomainError('Menu item not found.', 404, 'PRODUCT_NOT_FOUND');
    }

    const nextName = input.name !== undefined ? input.name.trim() : existing.name;
    if (!nextName || nextName.length < 2) {
      throw new DomainError('Item name must be at least 2 characters.', 400, 'INVALID_NAME');
    }
    const nextPrice =
      input.retailPriceCentavos !== undefined
        ? Math.trunc(input.retailPriceCentavos)
        : existing.retail_price_centavos;
    if (!Number.isInteger(nextPrice) || nextPrice <= 0) {
      throw new DomainError('Retail price must be greater than zero.', 400, 'INVALID_PRICE');
    }
    let nextCost =
      input.unitCostCentavos !== undefined
        ? Math.trunc(input.unitCostCentavos)
        : existing.unit_cost_centavos;
    if (!Number.isInteger(nextCost) || nextCost < 0) {
      throw new DomainError('Unit cost cannot be negative.', 400, 'INVALID_COST');
    }
    const nextShelf =
      input.defaultShelfLifeHours !== undefined
        ? Math.max(1, Math.min(72, Math.trunc(input.defaultShelfLifeHours)))
        : existing.default_shelf_life_hours;
    const nextAccent = input.accentColor?.trim() || existing.accent_color;
    const nextImageUrl = input.imageUrl !== undefined ? input.imageUrl : existing.image_url;

    if (existing.category === 'combo_box' && input.components !== undefined) {
      if (input.components.length === 0) {
        throw new DomainError('Combo box must include at least one single crepe roll component.', 400, 'MISSING_COMPONENTS');
      }
      // Deduplicate/merge duplicate componentProductId entries
      const merged = new Map<string, number>();
      for (const c of input.components) {
        merged.set(c.componentProductId, (merged.get(c.componentProductId) ?? 0) + Math.max(1, Math.trunc(c.requiredQty)));
      }
      let computedCost = 0;
      for (const [compId, reqQty] of merged.entries()) {
        const comp = sqlite.prepare('SELECT unit_cost_centavos, category FROM products WHERE id = ?').get(compId) as any;
        if (!comp || comp.category !== 'single_roll') {
          throw new DomainError('Combo components must be valid single crepe rolls.', 400, 'INVALID_COMPONENT');
        }
        computedCost += comp.unit_cost_centavos * reqQty;
      }
      nextCost = computedCost;

      sqlite.prepare('DELETE FROM combo_components WHERE combo_product_id = ?').run(productId);
      const ins = sqlite.prepare(
        'INSERT INTO combo_components (combo_product_id, component_product_id, required_qty) VALUES (?, ?, ?)'
      );
      for (const [compId, reqQty] of merged.entries()) {
        ins.run(productId, compId, reqQty);
      }
    }

    sqlite
      .prepare(
        `UPDATE products
         SET name = ?, retail_price_centavos = ?, unit_cost_centavos = ?, default_shelf_life_hours = ?, accent_color = ?, image_url = ?
         WHERE id = ?`
      )
      .run(nextName, nextPrice, nextCost, nextShelf, nextAccent, nextImageUrl, productId);

    return { ok: true, id: productId };
  });

  const out = tx();
  invalidateCache();
  return out;
}

// 7c. Remove Menu Product (Soft-delete is_active = 0 to preserve historical ledger & batch FK integrity)
export function deleteProduct(productId: string) {
  const tx = sqlite.transaction(() => {
    const existing = sqlite.prepare('SELECT id FROM products WHERE id = ? AND is_active = 1').get(productId);
    if (!existing) {
      throw new DomainError('Menu item not found.', 404, 'PRODUCT_NOT_FOUND');
    }
    sqlite.prepare('UPDATE products SET is_active = 0 WHERE id = ?').run(productId);
    return { ok: true, id: productId };
  });

  const out = tx();
  invalidateCache();
  return out;
}

// 8. Simulate Concurrent Terminal-2 Depletion (For demonstrating real ACID Offline Sync Conflict Resolution!)
export function simulateTerminal2Sale(productId: string) {
  const prod = sqlite.prepare('SELECT * FROM products WHERE id = ?').get(productId) as any;
  if (!prod || prod.category !== 'single_roll') {
    throw new DomainError('Select a single crepe roll SKU to simulate concurrent sale.', 400, 'INVALID_SKU');
  }
  const nowIso = new Date().toISOString();
  const row = sqlite
    .prepare(
      `SELECT COALESCE(SUM(walk_in_remaining), 0) AS avail
       FROM production_batches
       WHERE product_id = ? AND expires_at > ?`
    )
    .get(productId, nowIso) as { avail: number };

  if (row.avail <= 0) {
    throw new DomainError(`${prod.name} already has 0 walk-in stock.`, 400, 'ALREADY_DEPLETED');
  }

  return executePosSale({
    idempotencyKey: `sim-term2-${crypto.randomUUID()}`,
    items: [{ productId, quantity: row.avail }],
    paymentMethod: 'cash',
    operatorName: 'Terminal 2 (Simulated Concurrent Sale)',
  });
}

// 9. Kitchen Lead Multi-Batch Production Run (Atomic multi-flavor batch sheet)
export function createKitchenBatchRun(input: {
  runLabel: string;
  operatorName: string;
  entries: {
    productId: string;
    walkInAllocated: number;
    onlineAllocated: number;
    shelfLifeHours: number;
    unitCostCentavos?: number;
    notes?: string;
  }[];
}) {
  const tx = sqlite.transaction(() => {
    if (!input.entries || input.entries.length === 0) {
      throw new DomainError('Add at least one flavor to the kitchen production run.', 400, 'EMPTY_RUN');
    }

    const now = Date.now();
    const preparedAt = new Date(now).toISOString();
    const dateStamp = new Date(now).toISOString().slice(5, 10).replace('-', '');
    let baseCount = (sqlite.prepare('SELECT COUNT(*) AS c FROM production_batches').get() as { c: number }).c;

    const insertBatch = sqlite.prepare(
      `INSERT INTO production_batches (
        id, batch_code, product_id, prepared_at, expires_at,
        initial_quantity, walk_in_allocated, online_allocated,
        walk_in_remaining, online_remaining, spoiled_quantity, unit_cost_centavos, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    );

    const createdBatches: { id: string; batchCode: string; productName: string; totalQty: number }[] = [];
    let totalCostCentavos = 0;
    let totalRolls = 0;
    let totalWalkIn = 0;
    let totalOnline = 0;

    for (const item of input.entries) {
      const prod = sqlite.prepare('SELECT * FROM products WHERE id = ?').get(item.productId) as any;
      if (!prod || prod.category !== 'single_roll') {
        throw new DomainError(`Invalid crepe roll SKU in kitchen run: ${item.productId}`, 400, 'INVALID_BATCH_SKU');
      }
      const qty = item.walkInAllocated + item.onlineAllocated;
      if (qty <= 0) continue;

      baseCount += 1;
      const batchCode = `KCH-${dateStamp}-${String(baseCount).padStart(2, '0')}`;
      const id = crypto.randomUUID();
      const unitCost = item.unitCostCentavos ?? prod.unit_cost_centavos;
      const expiresAt = new Date(now + item.shelfLifeHours * 3600 * 1000).toISOString();
      const noteText = [input.runLabel.trim(), item.notes?.trim()].filter(Boolean).join(' — ');

      insertBatch.run(
        id,
        batchCode,
        prod.id,
        preparedAt,
        expiresAt,
        qty,
        item.walkInAllocated,
        item.onlineAllocated,
        item.walkInAllocated,
        item.onlineAllocated,
        unitCost,
        noteText || null
      );

      totalCostCentavos += qty * unitCost;
      totalRolls += qty;
      totalWalkIn += item.walkInAllocated;
      totalOnline += item.onlineAllocated;
      createdBatches.push({ id, batchCode, productName: prod.name, totalQty: qty });
    }

    if (createdBatches.length === 0 || totalRolls <= 0) {
      throw new DomainError('Enter at least 1 roll across your kitchen batch sheet.', 400, 'EMPTY_RUN');
    }

    const runRef = `RUN-${dateStamp}-${String(baseCount).padStart(2, '0')}`;
    const journal = writeBalancedJournal({
      eventType: 'batch_production_capitalization',
      referenceCode: runRef,
      description: `Kitchen Lead Run (${input.runLabel.trim()}): ${createdBatches.length} flavor batches, ${totalRolls} rolls (${totalWalkIn} walk-in / ${totalOnline} online)`,
      operatorName: input.operatorName || 'Kitchen Lead — Chiller',
      idempotencyKey: `kitchen-run-${crypto.randomUUID()}`,
      createdAt: preparedAt,
      lines: [
        {
          accountCode: '1200',
          debitCentavos: totalCostCentavos,
          creditCentavos: 0,
          memo: `Chilled kitchen batch run ${runRef} (${totalRolls} rolls across ${createdBatches.length} flavors)`,
        },
        {
          accountCode: '3010',
          debitCentavos: 0,
          creditCentavos: totalCostCentavos,
          memo: `Kitchen production clearing (${runRef})`,
        },
      ],
    });

    return {
      runRef,
      totalRolls,
      totalWalkIn,
      totalOnline,
      totalCostCentavos,
      batches: createdBatches,
      journal,
    };
  });

  const out = tx();
  invalidateCache();
  return out;
}

// 10. Full Store JSON Backup Export (For Cashier / Device Handoff)
export function exportFullDatabaseBackup(exportedBy: string): FullBackupBundle {
  const snap = getStoreSnapshot();
  return {
    schemaVersion: 'dreamrolls-backup-v1',
    exportedAt: new Date().toISOString(),
    storeName: 'Dream Rolls — Sta. Mesa, Manila',
    exportedBy: exportedBy || 'Counter Terminal',
    integrity: {
      totalDebitsCentavos: snap.trialBalance.totalDebitsCentavos,
      totalCreditsCentavos: snap.trialBalance.totalCreditsCentavos,
      isBalanced: snap.trialBalance.isBalanced,
    },
    tables: {
      accounts: sqlite.prepare('SELECT * FROM accounts ORDER BY code ASC').all() as Record<string, unknown>[],
      products: sqlite.prepare('SELECT * FROM products ORDER BY rowid ASC').all() as Record<string, unknown>[],
      combo_components: sqlite.prepare('SELECT * FROM combo_components').all() as Record<string, unknown>[],
      production_batches: sqlite.prepare('SELECT * FROM production_batches ORDER BY prepared_at ASC').all() as Record<string, unknown>[],
      customers: sqlite.prepare('SELECT * FROM customers ORDER BY created_at ASC').all() as Record<string, unknown>[],
      journal_entries: sqlite.prepare('SELECT * FROM journal_entries ORDER BY created_at ASC').all() as Record<string, unknown>[],
      journal_lines: sqlite.prepare('SELECT * FROM journal_lines ORDER BY rowid ASC').all() as Record<string, unknown>[],
      loyalty_events: sqlite.prepare('SELECT * FROM loyalty_events ORDER BY created_at ASC').all() as Record<string, unknown>[],
      preorders: sqlite.prepare('SELECT * FROM preorders ORDER BY created_at ASC').all() as Record<string, unknown>[],
      idempotency_receipts: sqlite.prepare('SELECT * FROM idempotency_receipts ORDER BY created_at ASC').all() as Record<string, unknown>[],
    },
  };
}

// 11. Atomic ACID Full Backup Restore onto New Device (With Zero-Sum Ledger Verification)
export function importFullDatabaseBackup(bundle: FullBackupBundle) {
  if (!bundle || bundle.schemaVersion !== 'dreamrolls-backup-v1' || !bundle.tables) {
    throw new DomainError('Unsupported or malformed Dream Rolls backup JSON file.', 400, 'INVALID_BACKUP');
  }

  const t = bundle.tables;
  if (!Array.isArray(t.accounts) || t.accounts.length === 0 || !Array.isArray(t.products) || t.products.length === 0) {
    throw new DomainError('Backup JSON is missing required Chart of Accounts or Products catalog.', 400, 'INCOMPLETE_BACKUP');
  }

  // Verify every single journal entry in the imported backup balances to 0 centavos BEFORE mutating DB
  const entryTotals = new Map<string, { debits: number; credits: number }>();
  for (const rawLine of t.journal_lines ?? []) {
    const line = rawLine as any;
    const d = Number(line.debit_centavos);
    const c = Number(line.credit_centavos);
    if (!Number.isInteger(d) || !Number.isInteger(c) || d < 0 || c < 0) {
      throw new DomainError('Backup rejected: journal line contains non-integer centavo values.', 400, 'CENTAVO_VIOLATION');
    }
    const curr = entryTotals.get(String(line.journal_entry_id)) ?? { debits: 0, credits: 0 };
    curr.debits += d;
    curr.credits += c;
    entryTotals.set(String(line.journal_entry_id), curr);
  }

  for (const [entryId, totals] of entryTotals.entries()) {
    if (totals.debits !== totals.credits || totals.debits <= 0) {
      throw new DomainError(
        `Backup rejected: journal entry ${entryId} is unbalanced (Debits=${totals.debits}c, Credits=${totals.credits}c).`,
        400,
        'UNBALANCED_BACKUP'
      );
    }
  }

  const restoreTx = sqlite.transaction(() => {
    // Temporarily lift immutability triggers solely inside this atomic verified restore transaction
    sqlite.exec(`
      DROP TRIGGER IF EXISTS trg_immutable_journal_entries_upd;
      DROP TRIGGER IF EXISTS trg_immutable_journal_entries_del;
      DROP TRIGGER IF EXISTS trg_immutable_journal_lines_upd;
      DROP TRIGGER IF EXISTS trg_immutable_journal_lines_del;
    `);

    try {
      // Clear tables in reverse FK dependency order
      sqlite.exec(`
        DELETE FROM idempotency_receipts;
        DELETE FROM loyalty_events;
        DELETE FROM preorders;
        DELETE FROM journal_lines;
        DELETE FROM journal_entries;
        DELETE FROM production_batches;
        DELETE FROM combo_components;
        DELETE FROM customers;
        DELETE FROM products;
        DELETE FROM accounts;
      `);

      const insAcct = sqlite.prepare(
        'INSERT INTO accounts (code, name, type, normal_balance) VALUES (?, ?, ?, ?)'
      );
      for (const r of t.accounts as any[]) {
        insAcct.run(String(r.code), String(r.name), String(r.type), String(r.normal_balance));
      }

      const insProd = sqlite.prepare(
        `INSERT INTO products (id, sku, name, category, retail_price_centavos, unit_cost_centavos, default_shelf_life_hours, image_url, visual_key, accent_color, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of t.products as any[]) {
        insProd.run(
          String(r.id),
          String(r.sku),
          String(r.name),
          String(r.category),
          Math.trunc(Number(r.retail_price_centavos)),
          Math.trunc(Number(r.unit_cost_centavos)),
          Math.trunc(Number(r.default_shelf_life_hours ?? 24)),
          r.image_url ? String(r.image_url) : null,
          String(r.visual_key ?? 'custom_roll'),
          String(r.accent_color ?? '#9E1B24'),
          r.is_active === 0 || r.is_active === false ? 0 : 1
        );
      }

      const insComp = sqlite.prepare(
        'INSERT INTO combo_components (combo_product_id, component_product_id, required_qty) VALUES (?, ?, ?)'
      );
      for (const r of (t.combo_components ?? []) as any[]) {
        insComp.run(String(r.combo_product_id), String(r.component_product_id), Math.trunc(Number(r.required_qty)));
      }

      const insBatch = sqlite.prepare(
        `INSERT INTO production_batches (
          id, batch_code, product_id, prepared_at, expires_at,
          initial_quantity, walk_in_allocated, online_allocated,
          walk_in_remaining, online_remaining, spoiled_quantity, unit_cost_centavos, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of (t.production_batches ?? []) as any[]) {
        insBatch.run(
          String(r.id),
          String(r.batch_code),
          String(r.product_id),
          String(r.prepared_at),
          String(r.expires_at),
          Math.trunc(Number(r.initial_quantity)),
          Math.trunc(Number(r.walk_in_allocated)),
          Math.trunc(Number(r.online_allocated)),
          Math.trunc(Number(r.walk_in_remaining)),
          Math.trunc(Number(r.online_remaining)),
          Math.trunc(Number(r.spoiled_quantity ?? 0)),
          Math.trunc(Number(r.unit_cost_centavos)),
          r.notes ? String(r.notes) : null
        );
      }

      const insCust = sqlite.prepare(
        `INSERT INTO customers (id, mobile, name, stamp_count, lifetime_rolls, free_rolls_redeemed, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of (t.customers ?? []) as any[]) {
        insCust.run(
          String(r.id),
          String(r.mobile),
          String(r.name),
          Math.trunc(Number(r.stamp_count ?? 0)),
          Math.trunc(Number(r.lifetime_rolls ?? 0)),
          Math.trunc(Number(r.free_rolls_redeemed ?? 0)),
          String(r.created_at),
          String(r.updated_at)
        );
      }

      const insJe = sqlite.prepare(
        `INSERT INTO journal_entries (id, entry_number, event_type, reference_code, description, operator_name, idempotency_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of (t.journal_entries ?? []) as any[]) {
        insJe.run(
          String(r.id),
          String(r.entry_number),
          String(r.event_type),
          String(r.reference_code),
          String(r.description),
          String(r.operator_name),
          String(r.idempotency_key),
          String(r.created_at)
        );
      }

      const insJl = sqlite.prepare(
        `INSERT INTO journal_lines (id, journal_entry_id, account_code, debit_centavos, credit_centavos, memo)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const r of (t.journal_lines ?? []) as any[]) {
        insJl.run(
          String(r.id),
          String(r.journal_entry_id),
          String(r.account_code),
          Math.trunc(Number(r.debit_centavos ?? 0)),
          Math.trunc(Number(r.credit_centavos ?? 0)),
          String(r.memo ?? '')
        );
      }

      const insLoy = sqlite.prepare(
        `INSERT INTO loyalty_events (id, customer_id, journal_entry_id, delta_stamps, event_type, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const r of (t.loyalty_events ?? []) as any[]) {
        insLoy.run(
          String(r.id),
          String(r.customer_id),
          String(r.journal_entry_id),
          Math.trunc(Number(r.delta_stamps)),
          String(r.event_type),
          String(r.created_at)
        );
      }

      const insPre = sqlite.prepare(
        `INSERT INTO preorders (
          id, qr_code, customer_name, customer_mobile, channel,
          payment_provider, payment_reference, total_centavos, total_cost_centavos,
          items_json, status, unearned_journal_id, clearing_journal_id, created_at, picked_up_at, pickup_window
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of (t.preorders ?? []) as any[]) {
        insPre.run(
          String(r.id),
          String(r.qr_code),
          String(r.customer_name),
          String(r.customer_mobile),
          String(r.channel),
          String(r.payment_provider),
          String(r.payment_reference),
          Math.trunc(Number(r.total_centavos)),
          Math.trunc(Number(r.total_cost_centavos)),
          typeof r.items_json === 'string' ? r.items_json : JSON.stringify(r.items_json ?? []),
          String(r.status),
          String(r.unearned_journal_id),
          r.clearing_journal_id ? String(r.clearing_journal_id) : null,
          String(r.created_at),
          r.picked_up_at ? String(r.picked_up_at) : null,
          String(r.pickup_window ?? 'Same Day Chilled Pickup')
        );
      }

      const insIdem = sqlite.prepare(
        `INSERT INTO idempotency_receipts (idempotency_key, response_json, created_at) VALUES (?, ?, ?)`
      );
      for (const r of (t.idempotency_receipts ?? []) as any[]) {
        insIdem.run(
          String(r.idempotency_key),
          typeof r.response_json === 'string' ? r.response_json : JSON.stringify(r.response_json ?? {}),
          String(r.created_at)
        );
      }

      const fkErrors = sqlite.pragma('foreign_key_check') as unknown[];
      if (fkErrors.length > 0) {
        throw new DomainError('Backup failed relational foreign-key integrity check.', 400, 'FK_INTEGRITY_ERROR');
      }
    } finally {
      // Always reinstate immutability triggers before transaction closes
      sqlite.exec(`
        CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_entries_upd
          BEFORE UPDATE ON journal_entries
          BEGIN
            SELECT RAISE(ABORT, 'Immutable Ledger: journal_entries cannot be updated.');
          END;

        CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_entries_del
          BEFORE DELETE ON journal_entries
          BEGIN
            SELECT RAISE(ABORT, 'Immutable Ledger: journal_entries cannot be deleted.');
          END;

        CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_lines_upd
          BEFORE UPDATE ON journal_lines
          BEGIN
            SELECT RAISE(ABORT, 'Immutable Ledger: journal_lines cannot be updated.');
          END;

        CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_lines_del
          BEFORE DELETE ON journal_lines
          BEGIN
            SELECT RAISE(ABORT, 'Immutable Ledger: journal_lines cannot be deleted.');
          END;
      `);
    }

    return {
      products: t.products.length,
      batches: (t.production_batches ?? []).length,
      customers: (t.customers ?? []).length,
      preorders: (t.preorders ?? []).length,
      journals: (t.journal_entries ?? []).length,
    };
  });

  const restoredCounts = restoreTx();
  invalidateCache();
  return restoredCounts;
}

// 12. Start Fresh Store (Clears demo/transactional batches, pre-orders, and journals while keeping Menu & Chart of Accounts)
export function resetStoreTransactions() {
  const resetTx = sqlite.transaction(() => {
    sqlite.exec(`
      DROP TRIGGER IF EXISTS trg_immutable_journal_entries_upd;
      DROP TRIGGER IF EXISTS trg_immutable_journal_entries_del;
      DROP TRIGGER IF EXISTS trg_immutable_journal_lines_upd;
      DROP TRIGGER IF EXISTS trg_immutable_journal_lines_del;
    `);
    try {
      sqlite.exec(`
        DELETE FROM idempotency_receipts;
        DELETE FROM loyalty_events;
        DELETE FROM preorders;
        DELETE FROM journal_lines;
        DELETE FROM journal_entries;
        DELETE FROM production_batches;
        DELETE FROM customers;
      `);
    } finally {
      sqlite.exec(`
        CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_entries_upd
          BEFORE UPDATE ON journal_entries
          BEGIN
            SELECT RAISE(ABORT, 'Immutable Ledger: journal_entries cannot be updated.');
          END;
        CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_entries_del
          BEFORE DELETE ON journal_entries
          BEGIN
            SELECT RAISE(ABORT, 'Immutable Ledger: journal_entries cannot be deleted.');
          END;
        CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_lines_upd
          BEFORE UPDATE ON journal_lines
          BEGIN
            SELECT RAISE(ABORT, 'Immutable Ledger: journal_lines cannot be updated.');
          END;
        CREATE TRIGGER IF NOT EXISTS trg_immutable_journal_lines_del
          BEFORE DELETE ON journal_lines
          BEGIN
            SELECT RAISE(ABORT, 'Immutable Ledger: journal_lines cannot be deleted.');
          END;
      `);
    }
  });
  resetTx();
  invalidateCache();
  return { ok: true };
}

