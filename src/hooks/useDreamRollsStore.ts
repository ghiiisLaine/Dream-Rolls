import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  deleteOutboxMutation,
  loadOutboxFromIdb,
  loadSnapshotFromIdb,
  putOutboxMutation,
  replaceOutboxInIdb,
  saveSnapshotToIdb,
} from '../lib/idb.ts';
import { apiFetch, isTauriRuntime, saveExportFile } from '../lib/apiClient.ts';
import { renderAnalyticsChartsToPng } from '../lib/chartCanvas.ts';
import {
  computeEffectiveStock,
  type FullBackupBundle,
  type OutboxMutation,
  type PickupCompletePayload,
  type PosSalePayload,
  type PreOrderCreatePayload,
  type Product,
  type StockConflictDetail,
  type StoreSnapshot,
} from '../shared/types.ts';

export interface SaleReceiptModalData {
  receiptCode: string;
  paidTotalCentavos: number;
  freeRollRetailCentavos: number;
  totalCogsCentavos: number;
  isOfflineQueued: boolean;
  items: {
    name: string;
    quantity: number;
    lineTotalCentavos: number;
    isFreeLoyalty?: boolean;
  }[];
  journalLines?: {
    accountCode: string;
    accountName: string;
    debitCentavos: number;
    creditCentavos: number;
    memo: string;
  }[];
  entryNumber?: string;
}

export interface ToastMessage {
  id: string;
  kind: 'success' | 'warning' | 'error' | 'info';
  title: string;
  detail?: string;
}

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `dr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Applies optimistic FEFO walk-in/online deductions to a cloned StoreSnapshot when operating offline,
 * so the Counter POS immediately locks out depleted crepe rolls and combos even with zero connectivity.
 */
function applyOptimisticSale(snapshot: StoreSnapshot, payload: PosSalePayload): StoreSnapshot {
  const next: StoreSnapshot = structuredClone(snapshot);
  const nowMs = Date.now();
  const prodMap = new Map(next.products.map((p) => [p.id, p]));

  const needs = new Map<string, number>();
  const allReq = [...payload.items];
  if (payload.redeemFreeRollProductId) {
    allReq.push({ productId: payload.redeemFreeRollProductId, quantity: 1 });
  }

  for (const item of allReq) {
    const p = prodMap.get(item.productId);
    if (!p) continue;
    if (p.category === 'single_roll') {
      needs.set(p.id, (needs.get(p.id) ?? 0) + item.quantity);
    } else {
      for (const c of p.components ?? []) {
        needs.set(c.componentProductId, (needs.get(c.componentProductId) ?? 0) + c.requiredQty * item.quantity);
      }
    }
  }

  for (const [prodId, qty] of needs.entries()) {
    let rem = qty;
    const batches = next.batches
      .filter((b) => b.productId === prodId && new Date(b.expiresAt).getTime() > nowMs && b.walkInRemaining > 0)
      .sort((a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime());
    for (const b of batches) {
      if (rem <= 0) break;
      const take = Math.min(b.walkInRemaining, rem);
      b.walkInRemaining -= take;
      rem -= take;
    }
  }

  // Optimistically update loyalty stamps locally
  if (payload.customerMobile) {
    let earned = 0;
    for (const i of payload.items) {
      const p = prodMap.get(i.productId);
      if (!p) continue;
      earned +=
        p.category === 'single_roll'
          ? i.quantity
          : (p.components ?? []).reduce((s, c) => s + c.requiredQty, 0) * i.quantity;
    }
    const cust = next.customers.find((c) => c.mobile === payload.customerMobile);
    if (cust) {
      cust.stampCount = Math.max(0, cust.stampCount + earned - (payload.redeemFreeRollProductId ? 8 : 0));
      cust.lifetimeRolls += earned + (payload.redeemFreeRollProductId ? 1 : 0);
      if (payload.redeemFreeRollProductId) cust.freeRollsRedeemed += 1;
    } else {
      next.customers.unshift({
        id: `offline-cust-${Date.now()}`,
        mobile: payload.customerMobile,
        name: payload.customerName?.trim() || 'Walk-in Guest',
        stampCount: earned,
        lifetimeRolls: earned,
        freeRollsRedeemed: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }
  }

  return next;
}

function applyOptimisticPickup(snapshot: StoreSnapshot, payload: PickupCompletePayload): StoreSnapshot {
  const next: StoreSnapshot = structuredClone(snapshot);
  const po = next.preorders.find((p) => p.id === payload.preorderId);
  if (po) {
    po.status = 'completed';
    po.pickedUpAt = new Date().toISOString();
  }
  return next;
}

export function useDreamRollsStore() {
  const [snapshot, setSnapshot] = useState<StoreSnapshot | null>(null);
  const [outbox, setOutbox] = useState<OutboxMutation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [browserOnline, setBrowserOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [operatorName, setOperatorName] = useState('Terminal 1 — Sta. Mesa');

  const isOffline = isTauriRuntime() ? simulatedOffline : (!browserOnline || simulatedOffline);
  const syncingRef = useRef(false);

  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = generateUuid();
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4800);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Tick every 30s so shelf-life countdowns and automatic batch expiry lockouts stay live
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const fetchSnapshot = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      const res = await apiFetch('/api/snapshot');
      if (!res.ok) throw new Error('Unable to load Dream Rolls server snapshot');
      const data = (await res.json()) as StoreSnapshot;
      setSnapshot(data);
      setError(null);
      await saveSnapshotToIdb(data);
      return data;
    } catch (err) {
      const cached = await loadSnapshotFromIdb();
      if (cached) {
        setSnapshot(cached);
        setError(null);
        return cached;
      }
      setError(err instanceof Error ? err.message : 'Unable to reach storefront server');
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  // Initial hydrate from IndexedDB + live server
  useEffect(() => {
    (async () => {
      const [cachedSnap, savedOutbox] = await Promise.all([
        loadSnapshotFromIdb(),
        loadOutboxFromIdb(),
      ]);
      if (cachedSnap) {
        setSnapshot(cachedSnap);
        setLoading(false);
      }
      setOutbox(savedOutbox);
      await fetchSnapshot(Boolean(cachedSnap));
    })();
  }, [fetchSnapshot]);

  const effectiveStock = useMemo(() => {
    if (!snapshot) {
      return {
        walkIn: {},
        online: {},
        expiredWalkIn: {},
        expiredOnline: {},
        lockedReasonByProductId: {},
      };
    }
    return computeEffectiveStock(snapshot.products, snapshot.batches, nowMs);
  }, [snapshot, nowMs]);

  const syncOutbox = useCallback(async () => {
    if (isOffline || syncingRef.current) return;
    const currentOutbox = await loadOutboxFromIdb();
    const pending = currentOutbox.filter((m) => m.status === 'pending');
    if (pending.length === 0) return;

    syncingRef.current = true;
    setIsSyncing(true);
    let syncedCount = 0;
    let conflictCount = 0;

    try {
      for (const item of pending) {
        const updating: OutboxMutation = { ...item, status: 'syncing' };
        await putOutboxMutation(updating);
        setOutbox((prev) => prev.map((m) => (m.id === item.id ? updating : m)));

        let endpoint = '/api/pos/sales';
        let body: unknown = item.payload;
        if (item.type === 'pickup_complete') {
          const p = item.payload as PickupCompletePayload;
          endpoint = `/api/preorders/${p.preorderId}/pickup`;
          body = {
            idempotencyKey: p.idempotencyKey,
            verifiedReference: p.verifiedReference,
            operatorName: p.operatorName,
          };
        } else if (item.type === 'preorder_create') {
          endpoint = '/api/preorders';
        }

        try {
          const res = await apiFetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          const data = await res.json();

          if (res.ok) {
            await deleteOutboxMutation(item.id);
            setOutbox((prev) => prev.filter((m) => m.id !== item.id));
            if (data.snapshot) {
              setSnapshot(data.snapshot);
              await saveSnapshotToIdb(data.snapshot);
            }
            syncedCount += 1;
          } else if (res.status === 409) {
            const conflicted: OutboxMutation = {
              ...item,
              status: 'conflict',
              conflictMessage: data.error || 'Inventory stock conflict detected during ACID sync.',
              conflictDetails: Array.isArray(data.details) ? (data.details as StockConflictDetail[]) : undefined,
            };
            await putOutboxMutation(conflicted);
            setOutbox((prev) => prev.map((m) => (m.id === item.id ? conflicted : m)));
            conflictCount += 1;
          } else {
            const conflicted: OutboxMutation = {
              ...item,
              status: 'conflict',
              conflictMessage: data.error || 'Sync rejected by server validation.',
            };
            await putOutboxMutation(conflicted);
            setOutbox((prev) => prev.map((m) => (m.id === item.id ? conflicted : m)));
            conflictCount += 1;
          }
        } catch {
          // Network dropped mid-sync: revert to pending
          const reverted: OutboxMutation = { ...item, status: 'pending' };
          await putOutboxMutation(reverted);
          setOutbox((prev) => prev.map((m) => (m.id === item.id ? reverted : m)));
          break;
        }
      }

      await fetchSnapshot(true);

      if (syncedCount > 0 && conflictCount === 0) {
        pushToast({
          kind: 'success',
          title: `Synced ${syncedCount} offline transaction${syncedCount > 1 ? 's' : ''}`,
          detail: 'All queued double-entry journals committed to the ACID ledger.',
        });
      } else if (conflictCount > 0) {
        pushToast({
          kind: 'warning',
          title: `${conflictCount} ACID sync conflict${conflictCount > 1 ? 's' : ''} need review`,
          detail: 'Open Ledger & Sync to reallocate stock or adjust quantities.',
        });
      }
    } finally {
      syncingRef.current = false;
      setIsSyncing(false);
    }
  }, [isOffline, fetchSnapshot, pushToast]);

  // Auto-sync when connectivity returns
  useEffect(() => {
    if (!isOffline && outbox.some((m) => m.status === 'pending')) {
      void syncOutbox();
    }
  }, [isOffline, outbox, syncOutbox]);

  // 1. Submit Walk-In POS Sale (Online ACID or Offline IndexedDB Queue)
  const submitPosSale = useCallback(
    async (
      input: Omit<PosSalePayload, 'idempotencyKey' | 'operatorName'>
    ): Promise<SaleReceiptModalData | null> => {
      if (!snapshot) return null;
      const idempotencyKey = generateUuid();
      const payload: PosSalePayload = {
        ...input,
        idempotencyKey,
        operatorName,
      };

      const prodMap = new Map<string, Product>(snapshot.products.map((p) => [p.id, p]));
      const paidTotalCentavos = payload.items.reduce(
        (sum, i) => sum + (prodMap.get(i.productId)?.retailPriceCentavos ?? 0) * i.quantity,
        0
      );
      const freeProd = payload.redeemFreeRollProductId
        ? prodMap.get(payload.redeemFreeRollProductId)
        : null;

      if (isOffline) {
        const offlineCode = `OFF-${Date.now().toString().slice(-6)}`;
        const mutation: OutboxMutation = {
          id: idempotencyKey,
          idempotencyKey,
          type: 'pos_sale',
          payload,
          createdAt: new Date().toISOString(),
          status: 'pending',
          summary: `Walk-in Sale (${payload.items.reduce((s, i) => s + i.quantity, 0)} item${payload.items.length === 1 ? '' : 's'}${freeProd ? ' + Free Roll' : ''}) via ${payload.paymentMethod.toUpperCase()}`,
          totalCentavos: paidTotalCentavos,
        };
        await putOutboxMutation(mutation);
        setOutbox((prev) => [...prev, mutation]);

        const optimistic = applyOptimisticSale(snapshot, payload);
        setSnapshot(optimistic);
        await saveSnapshotToIdb(optimistic);

        pushToast({
          kind: 'info',
          title: 'Saved offline — will sync automatically',
          detail: 'Walk-in stock updated locally. Will commit to ledger on reconnect.',
        });

        const items = [
          ...payload.items.map((i) => {
            const p = prodMap.get(i.productId)!;
            return {
              name: p.name,
              quantity: i.quantity,
              lineTotalCentavos: p.retailPriceCentavos * i.quantity,
            };
          }),
          ...(freeProd
            ? [
                {
                  name: `${freeProd.name} (Loyalty Reward)`,
                  quantity: 1,
                  lineTotalCentavos: 0,
                  isFreeLoyalty: true,
                },
              ]
            : []),
        ];

        return {
          receiptCode: offlineCode,
          paidTotalCentavos,
          freeRollRetailCentavos: freeProd?.retailPriceCentavos ?? 0,
          totalCogsCentavos: 0,
          isOfflineQueued: true,
          items,
        };
      }

      const res = await apiFetch('/api/pos/sales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({
          kind: 'error',
          title: res.status === 409 ? 'Stock Lockout Conflict' : 'Checkout Failed',
          detail: data.error || 'Could not process sale.',
        });
        await fetchSnapshot(true);
        return null;
      }

      if (data.snapshot) {
        setSnapshot(data.snapshot);
        await saveSnapshotToIdb(data.snapshot);
      }

      pushToast({
        kind: 'success',
        title: `Sale ${data.receiptCode} posted`,
        detail: `Balanced double-entry journal ${data.journal.entryNumber} committed.`,
      });

      return {
        receiptCode: data.receiptCode,
        paidTotalCentavos: data.paidTotalCentavos,
        freeRollRetailCentavos: data.freeRollRetailCentavos,
        totalCogsCentavos: data.totalCogsCentavos,
        isOfflineQueued: false,
        items: data.items,
        journalLines: data.journal.lines,
        entryNumber: data.journal.entryNumber,
      };
    },
    [snapshot, isOffline, operatorName, pushToast, fetchSnapshot]
  );

  // 2. Complete Express Pickup (Clears 2050 Unearned Revenue -> 4010 Sales Revenue)
  const completePickup = useCallback(
    async (preorderId: string, verifiedReference: string): Promise<boolean> => {
      if (!snapshot) return false;
      const po = snapshot.preorders.find((p) => p.id === preorderId);
      if (!po) return false;

      const idempotencyKey = generateUuid();
      const payload: PickupCompletePayload = {
        idempotencyKey,
        preorderId,
        verifiedReference,
        operatorName,
      };

      if (isOffline) {
        const mutation: OutboxMutation = {
          id: idempotencyKey,
          idempotencyKey,
          type: 'pickup_complete',
          payload,
          createdAt: new Date().toISOString(),
          status: 'pending',
          summary: `Express Pickup Clearing: ${po.qrCode} (${po.customerName})`,
          totalCentavos: po.totalCentavos,
        };
        await putOutboxMutation(mutation);
        setOutbox((prev) => [...prev, mutation]);

        const optimistic = applyOptimisticPickup(snapshot, payload);
        setSnapshot(optimistic);
        await saveSnapshotToIdb(optimistic);

        pushToast({
          kind: 'info',
          title: `Pickup ${po.qrCode} queued offline`,
          detail: 'Unearned revenue clearing will post automatically upon reconnect.',
        });
        return true;
      }

      const res = await apiFetch(`/api/preorders/${preorderId}/pickup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey,
          verifiedReference,
          operatorName,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({
          kind: 'error',
          title: 'Pickup Verification Failed',
          detail: data.error || 'Could not clear pickup order.',
        });
        return false;
      }

      if (data.snapshot) {
        setSnapshot(data.snapshot);
        await saveSnapshotToIdb(data.snapshot);
      }

      pushToast({
        kind: 'success',
        title: `Pickup ${data.qrCode} completed`,
        detail: `Cleared 2050-Unearned Revenue to 4010-Sales Revenue (${data.journal.entryNumber}).`,
      });
      return true;
    },
    [snapshot, isOffline, operatorName, pushToast]
  );

  // 3. Log New Pre-Paid Online Pre-Order (IG/FB/Web)
  const createPreOrder = useCallback(
    async (
      input: Omit<PreOrderCreatePayload, 'idempotencyKey' | 'operatorName'>
    ): Promise<{ qrCode: string } | null> => {
      if (isOffline) {
        pushToast({
          kind: 'warning',
          title: 'Pre-Order Intake requires online sync',
          detail: 'Reconnect to reserve online_preorder_stock and generate an official QR code.',
        });
        return null;
      }
      const res = await apiFetch('/api/preorders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...input,
          idempotencyKey: generateUuid(),
          operatorName,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({
          kind: 'error',
          title: 'Pre-Order Failed',
          detail: data.error || 'Insufficient online pre-order stock.',
        });
        return null;
      }
      if (data.snapshot) {
        setSnapshot(data.snapshot);
        await saveSnapshotToIdb(data.snapshot);
      }
      pushToast({
        kind: 'success',
        title: `Pre-order ${data.qrCode} logged`,
        detail: `Recorded Unearned Revenue liability (${data.journal.entryNumber}).`,
      });
      return { qrCode: data.qrCode };
    },
    [isOffline, operatorName, pushToast]
  );

  // 4. Create Chilled Batch Allocation
  const allocateBatch = useCallback(
    async (input: {
      productId: string;
      walkInAllocated: number;
      onlineAllocated: number;
      shelfLifeHours: number;
      unitCostCentavos?: number;
      notes?: string;
    }): Promise<boolean> => {
      if (isOffline) {
        pushToast({
          kind: 'warning',
          title: 'Reconnect to allocate production batches',
          detail: 'Batch capitalization writes directly to Finished Goods Inventory.',
        });
        return false;
      }
      const res = await apiFetch('/api/batches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, operatorName }),
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({ kind: 'error', title: 'Batch Allocation Error', detail: data.error });
        return false;
      }
      if (data.snapshot) {
        setSnapshot(data.snapshot);
        await saveSnapshotToIdb(data.snapshot);
      }
      pushToast({
        kind: 'success',
        title: `Batch ${data.batchCode} allocated`,
        detail: 'Walk-in & online pools updated and capitalized in Finished Goods Inventory.',
      });
      return true;
    },
    [isOffline, operatorName, pushToast]
  );

  // 5. Reallocate Batch Between Pools
  const reallocateBatch = useCallback(
    async (batchId: string, direction: 'online_to_walkin' | 'walkin_to_online', quantity: number) => {
      if (isOffline) {
        pushToast({ kind: 'warning', title: 'Reconnect to reallocate stock pools' });
        return false;
      }
      const res = await apiFetch(`/api/batches/${batchId}/reallocate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ direction, quantity }),
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({ kind: 'error', title: 'Reallocation Failed', detail: data.error });
        return false;
      }
      if (data.snapshot) {
        setSnapshot(data.snapshot);
        await saveSnapshotToIdb(data.snapshot);
      }
      pushToast({
        kind: 'success',
        title: 'Inventory pools rebalanced',
        detail: `Moved ${quantity} roll${quantity > 1 ? 's' : ''} ${direction === 'online_to_walkin' ? 'to Walk-In Counter' : 'to Online Pre-Orders'}.`,
      });
      return true;
    },
    [isOffline, pushToast]
  );

  // 6. Dispose Spoiled / Expired Batch Units (5020 / 1200)
  const disposeSpoilage = useCallback(
    async (batchId: string, pool: 'all' | 'walk_in' | 'online', reason: string) => {
      if (isOffline) {
        pushToast({ kind: 'warning', title: 'Reconnect to post spoilage write-off' });
        return false;
      }
      const res = await apiFetch(`/api/batches/${batchId}/dispose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pool, reason, operatorName }),
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({ kind: 'error', title: 'Spoilage Disposal Failed', detail: data.error });
        return false;
      }
      if (data.snapshot) {
        setSnapshot(data.snapshot);
        await saveSnapshotToIdb(data.snapshot);
      }
      pushToast({
        kind: 'success',
        title: `Disposed ${data.disposedUnits} expired roll${data.disposedUnits > 1 ? 's' : ''}`,
        detail: `Posted 5020-Spoilage & Shrink journal (${data.journal.entryNumber}).`,
      });
      return true;
    },
    [isOffline, operatorName, pushToast]
  );

  // 7. Create Custom Crepe Roll SKU or Combo Box
  const addCustomProduct = useCallback(
    async (input: {
      sku: string;
      name: string;
      category: 'single_roll' | 'combo_box';
      retailPriceCentavos: number;
      unitCostCentavos: number;
      defaultShelfLifeHours: number;
      accentColor: string;
      imageUrl?: string | null;
      components?: { componentProductId: string; requiredQty: number }[];
    }) => {
      if (isOffline) {
        pushToast({ kind: 'warning', title: 'Reconnect to edit menu catalog' });
        return false;
      }
      const res = await apiFetch('/api/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({ kind: 'error', title: 'Could not add SKU', detail: data.error });
        return false;
      }
      if (data.snapshot) {
        setSnapshot(data.snapshot);
        await saveSnapshotToIdb(data.snapshot);
      }
      pushToast({
        kind: 'success',
        title: `Added ${input.name} (${data.sku})`,
        detail: 'Available immediately across POS, Menu Editor, Batch Allocation, and Shelf Life views.',
      });
      return true;
    },
    [isOffline, pushToast]
  );

  // 7b. Update Existing Menu Item (Price, Name, Cost, Shelf Life, Photo, Combo Components)
  const updateMenuItem = useCallback(
    async (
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
    ) => {
      if (isOffline) {
        pushToast({ kind: 'warning', title: 'Reconnect to edit menu items' });
        return false;
      }
      const res = await apiFetch(`/api/products/${encodeURIComponent(productId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({ kind: 'error', title: 'Could not update item', detail: data.error });
        return false;
      }
      if (data.snapshot) {
        setSnapshot(data.snapshot);
        await saveSnapshotToIdb(data.snapshot);
      }
      pushToast({
        kind: 'success',
        title: `Updated ${input.name || 'menu item'}`,
        detail: 'New price and details are live on Counter POS.',
      });
      return true;
    },
    [isOffline, pushToast]
  );

  // 7c. Remove Menu Item from Active Menu
  const removeMenuItem = useCallback(
    async (productId: string) => {
      if (isOffline) {
        pushToast({ kind: 'warning', title: 'Reconnect to remove menu items' });
        return false;
      }
      const res = await apiFetch(`/api/products/${encodeURIComponent(productId)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({ kind: 'error', title: 'Could not remove item', detail: data.error });
        return false;
      }
      if (data.snapshot) {
        setSnapshot(data.snapshot);
        await saveSnapshotToIdb(data.snapshot);
      }
      pushToast({
        kind: 'info',
        title: 'Menu item removed',
        detail: 'Hidden from Counter POS while keeping past ledger history intact.',
      });
      return true;
    },
    [isOffline, pushToast]
  );

  // 8. Simulate Concurrent Terminal-2 Depletion (For testing ACID Offline Sync Conflicts!)
  const simulateConcurrentDepletion = useCallback(
    async (productId: string) => {
      const res = await apiFetch('/api/sync/simulate-depletion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId }),
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({ kind: 'warning', title: 'Simulation note', detail: data.error });
        return false;
      }
      // Deliberately do NOT overwrite offline client snapshot if we are currently simulating offline!
      if (!isOffline && data.snapshot) {
        setSnapshot(data.snapshot);
        await saveSnapshotToIdb(data.snapshot);
      }
      pushToast({
        kind: 'warning',
        title: 'Terminal 2 depleted server walk-in stock!',
        detail: isOffline
          ? 'Terminal 1 is still offline with stale cache. Reconnect to trigger ACID conflict resolution.'
          : 'Walk-in counter stock is now 0 on the server.',
      });
      return true;
    },
    [isOffline, pushToast]
  );

  // Conflict Resolution 1: Reallocate online_preorder_stock -> walk_in_counter_stock and retry mutation
  const resolveConflictByReallocatingOnline = useCallback(
    async (mutation: OutboxMutation) => {
      if (!mutation.conflictDetails || mutation.conflictDetails.length === 0) return;
      for (const c of mutation.conflictDetails) {
        const shortfall = Math.max(1, c.requestedQty - c.availableWalkIn);
        const res = await apiFetch('/api/inventory/reallocate-sku', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ productId: c.productId, quantity: shortfall }),
        });
        const data = await res.json();
        if (!res.ok) {
          pushToast({
            kind: 'error',
            title: 'Online pool insufficient',
            detail: data.error || `Cannot move ${shortfall}× ${c.name} from online pool.`,
          });
          return;
        }
      }

      const reset: OutboxMutation = {
        ...mutation,
        status: 'pending',
        conflictMessage: undefined,
        conflictDetails: undefined,
      };
      await putOutboxMutation(reset);
      setOutbox((prev) => prev.map((m) => (m.id === mutation.id ? reset : m)));
      await syncOutbox();
    },
    [pushToast, syncOutbox]
  );

  // Conflict Resolution 2: Discard conflicted draft and restore authoritative server snapshot
  const discardOutboxMutation = useCallback(
    async (mutationId: string) => {
      await deleteOutboxMutation(mutationId);
      setOutbox((prev) => prev.filter((m) => m.id !== mutationId));
      await fetchSnapshot(true);
      pushToast({
        kind: 'info',
        title: 'Offline draft discarded',
        detail: 'Local terminal state synced with authoritative server inventory.',
      });
    },
    [fetchSnapshot, pushToast]
  );

  // Conflict Resolution 3: Retry mutation directly (e.g., after manager allocated a fresh batch)
  const retryOutboxMutation = useCallback(
    async (mutation: OutboxMutation) => {
      const reset: OutboxMutation = {
        ...mutation,
        status: 'pending',
        conflictMessage: undefined,
        conflictDetails: undefined,
      };
      await putOutboxMutation(reset);
      setOutbox((prev) => prev.map((m) => (m.id === mutation.id ? reset : m)));
      await syncOutbox();
    },
    [syncOutbox]
  );

  // 9. Kitchen Lead Multi-Flavor Batch Production Run
  const allocateKitchenBatchRun = useCallback(
    async (input: {
      runLabel: string;
      entries: {
        productId: string;
        walkInAllocated: number;
        onlineAllocated: number;
        shelfLifeHours: number;
        unitCostCentavos?: number;
        notes?: string;
      }[];
    }): Promise<boolean> => {
      if (isOffline) {
        pushToast({
          kind: 'warning',
          title: 'Reconnect to post kitchen production run',
          detail: 'Batch capitalization writes directly to Finished Goods Inventory.',
        });
        return false;
      }

      const res = await apiFetch('/api/batches/kitchen-run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          runLabel: input.runLabel,
          operatorName,
          entries: input.entries,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({
          kind: 'error',
          title: 'Kitchen Batch Run Failed',
          detail: data.error || 'Unable to allocate kitchen batches.',
        });
        return false;
      }

      if (data.snapshot) {
        setSnapshot(data.snapshot);
        await saveSnapshotToIdb(data.snapshot);
      }

      pushToast({
        kind: 'success',
        title: `Kitchen run ${data.runRef} posted (${data.totalRolls} rolls)`,
        detail: `Added ${data.batches.length} chilled flavor batch${data.batches.length > 1 ? 'es' : ''} and balanced journal ${data.journal.entryNumber}.`,
      });
      return true;
    },
    [isOffline, operatorName, pushToast]
  );

  // 10. Download Full Store JSON Backup (For Switching to Cashier's Phone / New Device)
  const downloadJsonBackup = useCallback(async (): Promise<boolean> => {
    if (isOffline) {
      pushToast({
        kind: 'warning',
        title: 'Reconnect briefly to export complete JSON backup',
        detail: 'Full ACID database export reads directly from the store database.',
      });
      return false;
    }

    try {
      const res = await apiFetch(`/api/backup/export?operator=${encodeURIComponent(operatorName)}`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to generate store backup file.');
      }
      const bundle = (await res.json()) as FullBackupBundle;
      const localOutbox = await loadOutboxFromIdb();
      const fullPayload: FullBackupBundle = {
        ...bundle,
        outbox: localOutbox,
      };

      const stamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '');
      const filename = `dreamrolls-backup-${stamp}.json`;
      const blob = new Blob([JSON.stringify(fullPayload, null, 2)], {
        type: 'application/json',
      });
      const savedPath = await saveExportFile(filename, blob);

      pushToast({
        kind: 'success',
        title: `Saved ${filename}`,
        detail: savedPath
          ? `Saved to: ${savedPath}`
          : `Saved ${bundle.tables.production_batches.length} batches, ${bundle.tables.products.length} menu items, and ${bundle.tables.journal_entries.length} ledger journals.`,
      });
      return true;
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Backup Export Failed',
        detail: err instanceof Error ? err.message : 'Unable to download JSON backup.',
      });
      return false;
    }
  }, [isOffline, operatorName, pushToast]);

  // 11. Restore / Import Verified Store JSON Backup onto New Device
  const importJsonBackup = useCallback(
    async (bundle: FullBackupBundle): Promise<boolean> => {
      if (isOffline) {
        pushToast({
          kind: 'warning',
          title: 'Reconnect to restore backup onto this device',
          detail: 'Database restoration requires an active connection to the local store API.',
        });
        return false;
      }

      try {
        const res = await apiFetch('/api/backup/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bundle),
        });
        const data = await res.json();
        if (!res.ok) {
          pushToast({
            kind: 'error',
            title: 'Backup Restore Rejected',
            detail: data.error || 'The selected JSON file failed integrity validation.',
          });
          return false;
        }

        if (data.snapshot) {
          setSnapshot(data.snapshot);
          await saveSnapshotToIdb(data.snapshot);
        }

        const restoredOutbox = Array.isArray(bundle.outbox) ? bundle.outbox : [];
        await replaceOutboxInIdb(restoredOutbox);
        setOutbox(restoredOutbox);

        pushToast({
          kind: 'success',
          title: 'Device data restored successfully',
          detail: `Loaded ${data.restoredCounts.products} SKUs, ${data.restoredCounts.batches} batches, ${data.restoredCounts.customers} customers, and ${data.restoredCounts.journals} balanced journals.`,
        });
        return true;
      } catch (err) {
        pushToast({
          kind: 'error',
          title: 'Import Failed',
          detail: err instanceof Error ? err.message : 'Could not restore JSON backup.',
        });
        return false;
      }
    },
    [isOffline, pushToast]
  );

  // 12. Download Graphed Multi-Sheet Excel (.xlsx) Analytics Workbook
  const downloadExcelAnalytics = useCallback(async (): Promise<boolean> => {
    if (!snapshot) return false;
    if (isOffline) {
      pushToast({
        kind: 'warning',
        title: 'Reconnect to generate graphed Excel (.xlsx)',
        detail: 'You can still use the CSV Summary fallback while offline.',
      });
      return false;
    }

    try {
      const charts = renderAnalyticsChartsToPng(snapshot, nowMs);
      const res = await apiFetch('/api/export/excel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ charts }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to generate Excel workbook.');
      }

      const blob = await res.blob();
      const dateStr = new Date().toISOString().slice(0, 10);
      const filename = `dreamrolls-analytics-${dateStr}.xlsx`;
      const savedPath = await saveExportFile(filename, blob);

      pushToast({
        kind: 'success',
        title: `Saved ${filename}`,
        detail: savedPath
          ? `Saved to: ${savedPath}`
          : 'Check your Downloads folder (or use Copy for Google Sheets in the Live Spreadsheet Viewer to paste directly).',
      });
      return true;
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Excel Export Failed',
        detail: err instanceof Error ? err.message : 'Could not generate .xlsx workbook.',
      });
      return false;
    }
  }, [snapshot, isOffline, nowMs, pushToast]);

  // 13. Start Fresh Store (Clears demo/transactional batches, pre-orders & journals; preserves Menu & Chart of Accounts)
  const resetStoreData = useCallback(async (): Promise<boolean> => {
    if (isOffline) {
      pushToast({ kind: 'warning', title: 'Reconnect to reset store data' });
      return false;
    }
    try {
      const res = await apiFetch('/api/store/reset', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        pushToast({ kind: 'error', title: 'Reset Failed', detail: data.error });
        return false;
      }
      if (data.snapshot) {
        setSnapshot(data.snapshot);
        await saveSnapshotToIdb(data.snapshot);
      }
      await replaceOutboxInIdb([]);
      setOutbox([]);
      pushToast({
        kind: 'success',
        title: 'Store reset for a fresh start',
        detail: 'Cleared demo batches, pre-orders, and journals while keeping your Menu and Chart of Accounts.',
      });
      return true;
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Reset Failed',
        detail: err instanceof Error ? err.message : 'Unable to reset store data.',
      });
      return false;
    }
  }, [isOffline, pushToast]);

  return {
    snapshot,
    outbox,
    loading,
    error,
    browserOnline,
    simulatedOffline,
    setSimulatedOffline,
    isOffline,
    isSyncing,
    nowMs,
    effectiveStock,
    toasts,
    dismissToast,
    operatorName,
    setOperatorName,
    fetchSnapshot,
    syncOutbox,
    submitPosSale,
    completePickup,
    createPreOrder,
    allocateBatch,
    allocateKitchenBatchRun,
    reallocateBatch,
    disposeSpoilage,
    addCustomProduct,
    updateMenuItem,
    removeMenuItem,
    simulateConcurrentDepletion,
    resolveConflictByReallocatingOnline,
    discardOutboxMutation,
    retryOutboxMutation,
    downloadJsonBackup,
    importJsonBackup,
    downloadExcelAnalytics,
    resetStoreData,
  };
}
