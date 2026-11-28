export type ProductCategory = 'single_roll' | 'combo_box';

export type PaymentMethod = 'cash' | 'gcash' | 'maya';

export type PreOrderChannel = 'instagram_dm' | 'facebook_dm' | 'web_form';

export type PreOrderStatus = 'prepaid_pending_pickup' | 'completed';

export type WorkspaceTab = 'pos' | 'pickup' | 'batches' | 'shelf_life' | 'ledger' | 'backup';

export type ShelfLifeTier = 'peak_chilled' | 'fresh' | 'expiring_soon' | 'expired';

export interface ComboComponent {
  comboProductId: string;
  componentProductId: string;
  requiredQty: number;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  category: ProductCategory;
  retailPriceCentavos: number;
  unitCostCentavos: number;
  defaultShelfLifeHours: number;
  imageUrl: string | null;
  visualKey: string;
  accentColor: string;
  isActive: boolean;
  components?: ComboComponent[];
}

export interface ProductionBatch {
  id: string;
  batchCode: string;
  productId: string;
  preparedAt: string; // ISO timestamp
  expiresAt: string;  // ISO timestamp
  initialQuantity: number;
  walkInAllocated: number;
  onlineAllocated: number;
  walkInRemaining: number;
  onlineRemaining: number;
  spoiledQuantity: number;
  unitCostCentavos: number;
  notes: string | null;
}

export interface Customer {
  id: string;
  mobile: string; // 11-digit PH mobile 09XXXXXXXXX
  name: string;
  stampCount: number;
  lifetimeRolls: number;
  freeRollsRedeemed: number;
  createdAt: string;
  updatedAt: string;
}

export interface LoyaltyEvent {
  id: string;
  customerId: string;
  journalEntryId: string;
  deltaStamps: number;
  eventType: 'earned' | 'redeemed';
  createdAt: string;
}

export interface OrderLineItem {
  productId: string;
  sku: string;
  name: string;
  quantity: number;
  unitPriceCentavos: number;
  lineTotalCentavos: number;
  isFreeLoyalty?: boolean;
}

export interface PreOrder {
  id: string;
  qrCode: string;
  customerName: string;
  customerMobile: string;
  channel: PreOrderChannel;
  paymentProvider: 'gcash' | 'maya';
  paymentReference: string;
  totalCentavos: number;
  totalCostCentavos: number;
  items: OrderLineItem[];
  status: PreOrderStatus;
  unearnedJournalId: string;
  clearingJournalId: string | null;
  createdAt: string;
  pickedUpAt: string | null;
  pickupWindow: string;
}

export interface Account {
  code: string;
  name: string;
  type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  normalBalance: 'debit' | 'credit';
  debitTotalCentavos: number;
  creditTotalCentavos: number;
  balanceCentavos: number;
}

export interface JournalLine {
  id: string;
  journalEntryId: string;
  accountCode: string;
  accountName: string;
  debitCentavos: number;
  creditCentavos: number;
  memo: string;
}

export interface JournalEntry {
  id: string;
  entryNumber: string;
  eventType:
    | 'pos_walkin_sale'
    | 'pos_loyalty_redemption'
    | 'preorder_payment'
    | 'preorder_pickup_clearing'
    | 'batch_production_capitalization'
    | 'spoilage_writeoff';
  referenceCode: string;
  description: string;
  operatorName: string;
  idempotencyKey: string;
  createdAt: string;
  lines: JournalLine[];
}

export interface TrialBalance {
  totalDebitsCentavos: number;
  totalCreditsCentavos: number;
  varianceCentavos: number;
  isBalanced: boolean;
}

export interface StoreSnapshot {
  products: Product[];
  batches: ProductionBatch[];
  customers: Customer[];
  preorders: PreOrder[];
  accounts: Account[];
  journals: JournalEntry[];
  trialBalance: TrialBalance;
  serverTime: string;
}

export interface StockConflictDetail {
  productId: string;
  sku: string;
  name: string;
  requestedQty: number;
  availableWalkIn: number;
  availableOnline: number;
}

export type OutboxMutationType = 'pos_sale' | 'pickup_complete' | 'preorder_create';

export interface PosSalePayload {
  idempotencyKey: string;
  items: { productId: string; quantity: number }[];
  paymentMethod: PaymentMethod;
  paymentReference?: string;
  customerMobile?: string;
  customerName?: string;
  redeemFreeRollProductId?: string | null;
  operatorName: string;
}

export interface PickupCompletePayload {
  idempotencyKey: string;
  preorderId: string;
  verifiedReference: string;
  operatorName: string;
}

export interface PreOrderCreatePayload {
  idempotencyKey: string;
  customerName: string;
  customerMobile: string;
  channel: PreOrderChannel;
  paymentProvider: 'gcash' | 'maya';
  paymentReference: string;
  pickupWindow: string;
  items: { productId: string; quantity: number }[];
  operatorName: string;
}

export interface OutboxMutation {
  id: string;
  idempotencyKey: string;
  type: OutboxMutationType;
  payload: PosSalePayload | PickupCompletePayload | PreOrderCreatePayload;
  createdAt: string;
  status: 'pending' | 'syncing' | 'conflict';
  summary: string;
  totalCentavos: number;
  conflictMessage?: string;
  conflictDetails?: StockConflictDetail[];
}

export interface EffectiveStockMap {
  walkIn: Record<string, number>;
  online: Record<string, number>;
  expiredWalkIn: Record<string, number>;
  expiredOnline: Record<string, number>;
  lockedReasonByProductId: Record<string, string | null>;
}

export interface FullBackupBundle {
  schemaVersion: 'dreamrolls-backup-v1';
  exportedAt: string;
  storeName: string;
  exportedBy: string;
  integrity: {
    totalDebitsCentavos: number;
    totalCreditsCentavos: number;
    isBalanced: boolean;
  };
  tables: {
    accounts: Record<string, unknown>[];
    products: Record<string, unknown>[];
    combo_components: Record<string, unknown>[];
    production_batches: Record<string, unknown>[];
    customers: Record<string, unknown>[];
    journal_entries: Record<string, unknown>[];
    journal_lines: Record<string, unknown>[];
    loyalty_events: Record<string, unknown>[];
    preorders: Record<string, unknown>[];
    idempotency_receipts: Record<string, unknown>[];
  };
  outbox?: OutboxMutation[];
}

/**
 * Strict integer centavo formatter (e.g., 29000 -> "₱290.00")
 * Never performs floating-point arithmetic on money.
 */
export function formatCentavos(centavos: number): string {
  const safe = Math.trunc(Number.isFinite(centavos) ? centavos : 0);
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const pesos = Math.floor(abs / 100);
  const cents = abs % 100;
  return `${sign}₱${pesos.toLocaleString('en-PH')}.${String(cents).padStart(2, '0')}`;
}

export function formatShortPeso(centavos: number): string {
  const safe = Math.trunc(Number.isFinite(centavos) ? centavos : 0);
  const pesos = Math.floor(Math.abs(safe) / 100);
  const cents = Math.abs(safe) % 100;
  if (cents === 0) return `P${pesos.toLocaleString('en-PH')}`;
  return `P${pesos.toLocaleString('en-PH')}.${String(cents).padStart(2, '0')}`;
}

export function isValidPhMobile(mobile: string): boolean {
  return /^09\d{9}$/.test(mobile.trim());
}

export function getShelfLifeStatus(expiresAt: string, nowMs: number = Date.now()): {
  tier: ShelfLifeTier;
  label: string;
  msRemaining: number;
  formattedRemaining: string;
} {
  const expMs = new Date(expiresAt).getTime();
  const diff = expMs - nowMs;

  if (diff <= 0) {
    const overdueMins = Math.max(1, Math.floor(Math.abs(diff) / 60000));
    const hrs = Math.floor(overdueMins / 60);
    const mins = overdueMins % 60;
    return {
      tier: 'expired',
      label: 'Expired — Dispose',
      msRemaining: diff,
      formattedRemaining: hrs > 0 ? `-${hrs}h ${mins}m` : `-${mins}m`,
    };
  }

  const totalMins = Math.floor(diff / 60000);
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  const formattedRemaining = hrs > 0 ? `${hrs}h ${mins}m left` : `${mins}m left`;

  if (hrs < 3) {
    return {
      tier: 'expiring_soon',
      label: 'Expiring Soon',
      msRemaining: diff,
      formattedRemaining,
    };
  }
  if (hrs >= 14) {
    return {
      tier: 'peak_chilled',
      label: 'Peak Chilled',
      msRemaining: diff,
      formattedRemaining,
    };
  }
  return {
    tier: 'fresh',
    label: 'Fresh Window',
    msRemaining: diff,
    formattedRemaining,
  };
}

/**
 * Computes live effective sellable walk-in and online stock from unexpired batches,
 * and enforces Combo Box availability = MIN(floor(component_stock / required_qty)).
 */
export function computeEffectiveStock(
  products: Product[],
  batches: ProductionBatch[],
  nowMs: number = Date.now()
): EffectiveStockMap {
  const walkIn: Record<string, number> = {};
  const online: Record<string, number> = {};
  const expiredWalkIn: Record<string, number> = {};
  const expiredOnline: Record<string, number> = {};
  const lockedReasonByProductId: Record<string, string | null> = {};

  for (const p of products) {
    walkIn[p.id] = 0;
    online[p.id] = 0;
    expiredWalkIn[p.id] = 0;
    expiredOnline[p.id] = 0;
    lockedReasonByProductId[p.id] = null;
  }

  for (const b of batches) {
    const isExpired = new Date(b.expiresAt).getTime() <= nowMs;
    if (isExpired) {
      expiredWalkIn[b.productId] = (expiredWalkIn[b.productId] ?? 0) + b.walkInRemaining;
      expiredOnline[b.productId] = (expiredOnline[b.productId] ?? 0) + b.onlineRemaining;
    } else {
      walkIn[b.productId] = (walkIn[b.productId] ?? 0) + b.walkInRemaining;
      online[b.productId] = (online[b.productId] ?? 0) + b.onlineRemaining;
    }
  }

  const productById = new Map(products.map((p) => [p.id, p]));

  for (const p of products) {
    if (p.category === 'single_roll') {
      if ((walkIn[p.id] ?? 0) <= 0) {
        lockedReasonByProductId[p.id] =
          (expiredWalkIn[p.id] ?? 0) > 0
            ? 'All walk-in batches expired'
            : 'Walk-in counter stock depleted';
      }
    }
  }

  for (const p of products) {
    if (p.category === 'combo_box') {
      const comps = p.components ?? [];
      if (comps.length === 0) {
        walkIn[p.id] = 0;
        online[p.id] = 0;
        lockedReasonByProductId[p.id] = 'No component SKUs configured';
        continue;
      }

      let minWalkIn = Number.MAX_SAFE_INTEGER;
      let minOnline = Number.MAX_SAFE_INTEGER;
      const missingComponents: string[] = [];

      for (const c of comps) {
        const compWalkIn = walkIn[c.componentProductId] ?? 0;
        const compOnline = online[c.componentProductId] ?? 0;
        const possibleWalkIn = Math.floor(compWalkIn / c.requiredQty);
        const possibleOnline = Math.floor(compOnline / c.requiredQty);
        if (possibleWalkIn < minWalkIn) minWalkIn = possibleWalkIn;
        if (possibleOnline < minOnline) minOnline = possibleOnline;
        if (possibleWalkIn <= 0) {
          const compProd = productById.get(c.componentProductId);
          missingComponents.push(compProd ? compProd.name : c.componentProductId);
        }
      }

      walkIn[p.id] = minWalkIn === Number.MAX_SAFE_INTEGER ? 0 : minWalkIn;
      online[p.id] = minOnline === Number.MAX_SAFE_INTEGER ? 0 : minOnline;

      if (walkIn[p.id] <= 0) {
        lockedReasonByProductId[p.id] =
          missingComponents.length > 0
            ? `Auto-locked: ${missingComponents.slice(0, 2).join(', ')} out of walk-in stock`
            : 'Auto-locked: component stock depleted';
      }
    }
  }

  return { walkIn, online, expiredWalkIn, expiredOnline, lockedReasonByProductId };
}
