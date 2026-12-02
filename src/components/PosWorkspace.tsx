import React, { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  CreditCard,
  Lock,
  Minus,
  Plus,
  Search,
  ShoppingBag,
  Smartphone,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import type { SaleReceiptModalData } from '../hooks/useDreamRollsStore.ts';
import {
  formatCentavos,
  type EffectiveStockMap,
  type PaymentMethod,
  type PosSalePayload,
  type Product,
} from '../shared/types.ts';
import { CrepeVisual } from './CrepeVisual.tsx';

interface PosWorkspaceProps {
  products: Product[];
  effectiveStock: EffectiveStockMap;
  isOffline: boolean;
  onSubmitSale: (
    input: Omit<PosSalePayload, 'idempotencyKey' | 'operatorName'>
  ) => Promise<SaleReceiptModalData | null>;
}

interface CartItem {
  productId: string;
  quantity: number;
}

export const PosWorkspace: React.FC<PosWorkspaceProps> = ({
  products,
  effectiveStock,
  isOffline,
  onSubmitSale,
}) => {
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'single_roll' | 'combo_box'>('all');
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [paymentReference, setPaymentReference] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<SaleReceiptModalData | null>(null);
  const checkoutRef = useRef<HTMLElement | null>(null);

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  // Calculate single-roll quantities currently reserved inside the active cart
  const reservedInCart = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of cart) {
      const p = productMap.get(item.productId);
      if (!p) continue;
      if (p.category === 'single_roll') {
        map[p.id] = (map[p.id] ?? 0) + item.quantity;
      } else {
        for (const c of p.components ?? []) {
          map[c.componentProductId] =
            (map[c.componentProductId] ?? 0) + c.requiredQty * item.quantity;
        }
      }
    }
    return map;
  }, [cart, productMap]);

  // Remaining addable stock per product taking active cart into account
  const remainingAddable = useMemo(() => {
    const out: Record<string, number> = {};
    for (const p of products) {
      if (p.category === 'single_roll') {
        const base = effectiveStock.walkIn[p.id] ?? 0;
        out[p.id] = Math.max(0, base - (reservedInCart[p.id] ?? 0));
      } else {
        const comps = p.components ?? [];
        if (comps.length === 0) {
          out[p.id] = 0;
          continue;
        }
        let minPossible = Number.MAX_SAFE_INTEGER;
        for (const c of comps) {
          const compBase = effectiveStock.walkIn[c.componentProductId] ?? 0;
          const compLeft = Math.max(0, compBase - (reservedInCart[c.componentProductId] ?? 0));
          const possible = Math.floor(compLeft / c.requiredQty);
          if (possible < minPossible) minPossible = possible;
        }
        out[p.id] = minPossible === Number.MAX_SAFE_INTEGER ? 0 : minPossible;
      }
    }
    return out;
  }, [products, effectiveStock.walkIn, reservedInCart]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q);
    });
  }, [products, categoryFilter, search]);

  const addToCart = (product: Product) => {
    const baseWalkIn = effectiveStock.walkIn[product.id] ?? 0;
    if (baseWalkIn <= 0 || (remainingAddable[product.id] ?? 0) <= 0) return;

    setCart((prev) => {
      const idx = prev.findIndex((i) => i.productId === product.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 };
        return next;
      }
      return [...prev, { productId: product.id, quantity: 1 }];
    });
  };

  const decrementCart = (productId: string) => {
    setCart((prev) =>
      prev
        .map((i) => (i.productId === productId ? { ...i, quantity: i.quantity - 1 } : i))
        .filter((i) => i.quantity > 0)
    );
  };

  const removeFromCart = (productId: string) => {
    setCart((prev) => prev.filter((i) => i.productId !== productId));
  };

  const subtotalCentavos = useMemo(
    () =>
      cart.reduce(
        (sum, item) => sum + (productMap.get(item.productId)?.retailPriceCentavos ?? 0) * item.quantity,
        0
      ),
    [cart, productMap]
  );

  const submitOrder = async () => {
    if (cart.length === 0) return;
    if ((paymentMethod === 'gcash' || paymentMethod === 'maya') && subtotalCentavos > 0 && paymentReference.trim().length < 4) {
      checkoutRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    setSubmitting(true);
    try {
      const res = await onSubmitSale({
        items: cart,
        paymentMethod,
        paymentReference: paymentMethod === 'cash' ? undefined : paymentReference.trim(),
      });
      if (res) {
        setReceipt(res);
        setCart([]);
        setPaymentReference('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitOrder();
  };

  const totalCartItemsCount = useMemo(
    () => cart.reduce((sum, i) => sum + i.quantity, 0),
    [cart]
  );

  const lockedCount = products.filter((p) => (effectiveStock.walkIn[p.id] ?? 0) <= 0).length;

  return (
    <div className="grid grid-cols-1 gap-5 pb-24 lg:pb-0 lg:grid-cols-12 items-start">
      {/* Left 8 columns: Classic Crepe Rolls & Combo Menu Grid */}
      <div className="lg:col-span-8 space-y-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold tracking-wide text-[#4B77BE]">
              Module A · Counter Point-of-Sale
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#9E1B24] lowercase">
              classic crepe rolls
            </h1>
            <p className="mt-0.5 text-sm text-[#765F59]">
              Walk-in counter pool only · {products.length - lockedCount} available · {lockedCount} auto-locked
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#765F59]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search flavor or SKU..."
                className="w-48 rounded-lg border border-[#EBDCCB] bg-white py-2 pl-9 pr-3 text-sm text-[#2A1815] placeholder:text-[#765F59]/70 focus:border-[#4B77BE] focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2">
              <div className="inline-flex items-center rounded-lg border border-[#EBDCCB] bg-[#F9F3E9] p-1">
                {(
                  [
                    ['all', 'All'],
                    ['single_roll', 'Crepe Rolls'],
                    ['combo_box', 'Combo Boxes'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setCategoryFilter(key)}
                    className={`rounded-md px-2.5 sm:px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      categoryFilter === key
                        ? 'bg-white text-[#9E1B24] shadow-xs'
                        : 'text-[#765F59] hover:text-[#2A1815]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Mobile & Tablet only: separate red Checkout button jumping to Counter Order below */}
              <button
                type="button"
                onClick={() =>
                  checkoutRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }
                className="lg:hidden inline-flex items-center gap-1.5 rounded-lg bg-[#9E1B24] px-3 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#82141C] active:scale-[0.98] transition-all whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ShoppingBag className="h-3.5 w-3.5" />
                <span>Checkout{totalCartItemsCount > 0 ? ` (${totalCartItemsCount})` : ''}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Product Card Grid: 3-per-row on mobile, 4-per-row on desktop/tablet */}
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4">
          {filteredProducts.map((product) => {
            const walkInTotal = effectiveStock.walkIn[product.id] ?? 0;
            const addable = remainingAddable[product.id] ?? 0;
            const inCartQty = cart.find((c) => c.productId === product.id)?.quantity ?? 0;
            const isLocked = walkInTotal <= 0;
            const isMaxed = !isLocked && addable <= 0;
            const lockReason = effectiveStock.lockedReasonByProductId[product.id];
            const onlinePool = effectiveStock.online[product.id] ?? 0;

            return (
              <button
                key={product.id}
                type="button"
                disabled={isLocked || isMaxed}
                onClick={() => addToCart(product)}
                className={`group relative flex flex-col overflow-hidden rounded-lg sm:rounded-xl border text-left transition-all duration-150 ${
                  isLocked
                    ? 'cursor-not-allowed border-[#9E1B24]/30 bg-[#FAF5F2]'
                    : isMaxed
                      ? 'cursor-not-allowed border-[#EBDCCB] bg-white opacity-75'
                      : 'cursor-pointer border-[#EBDCCB] bg-white hover:-translate-y-0.5 hover:border-[#9E1B24]/50 hover:shadow-md'
                }`}
              >
                <div className="relative w-full">
                  <CrepeVisual product={product} isLocked={isLocked} />

                  {isLocked && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#2A1815]/68 p-1.5 sm:p-4 text-center">
                      <div className="flex items-center gap-1 sm:gap-1.5 text-[10px] sm:text-xs font-bold tracking-wide text-white uppercase">
                        <Lock className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-[#F48296] shrink-0" />
                        <span className="sm:hidden">Sold Out</span>
                        <span className="hidden sm:inline">Auto-Locked · Sold Out</span>
                      </div>
                      <p className="hidden sm:block mt-1.5 text-[11px] leading-snug text-[#FFFDF7]/90">
                        {lockReason || 'Walk-in counter stock is 0'}
                      </p>
                    </div>
                  )}

                  {inCartQty > 0 && !isLocked && (
                    <div className="absolute left-1.5 top-1.5 sm:left-2.5 sm:top-2.5 flex h-5 min-w-5 sm:h-7 sm:min-w-7 items-center justify-center rounded-md sm:rounded-lg bg-[#9E1B24] px-1 sm:px-2 font-mono text-[10px] sm:text-xs font-bold text-white tabular-nums shadow-sm">
                      ×{inCartQty}
                    </div>
                  )}
                </div>

                <div className="flex flex-1 flex-col justify-between p-2 sm:p-2.5">
                  <div>
                    <div className="flex items-baseline justify-between gap-1 sm:gap-1.5">
                      <h3
                        className={`font-display text-xs sm:text-sm font-bold leading-tight sm:leading-snug lowercase line-clamp-2 ${
                          isLocked ? 'text-[#765F59] line-through' : 'text-[#9E1B24]'
                        }`}
                      >
                        {product.name}
                      </h3>
                    </div>

                    <div className="hidden sm:flex mt-0.5 items-center gap-1 text-[11px] text-[#765F59]">
                      <span className="font-mono truncate">{product.sku}</span>
                    </div>

                    {product.category === 'combo_box' && product.components && (
                      <p className="hidden sm:block mt-1.5 text-[11px] leading-relaxed text-[#765F59]">
                        Min-stock rule:{' '}
                        {product.components
                          .map((c) => {
                            const comp = productMap.get(c.componentProductId);
                            const st = effectiveStock.walkIn[c.componentProductId] ?? 0;
                            return `${comp?.name.split(' ')[0] ?? c.componentProductId} (${st})`;
                          })
                          .join(' · ')}
                      </p>
                    )}
                  </div>

                  <div className="mt-1.5 sm:mt-3 flex items-center justify-between border-t border-[#F3E9DB] pt-1.5 sm:pt-2.5 text-[10px] sm:text-xs">
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        isLocked
                          ? 'text-[#B91C1C]'
                          : walkInTotal <= 3
                            ? 'text-[#B45309]'
                            : 'text-[#15803D]'
                      }`}
                    >
                      <span className="sm:hidden">{isLocked ? '0 left' : `${addable} left`}</span>
                      <span className="hidden sm:inline">
                        {isLocked
                          ? '0 walk-in left'
                          : `${addable} walk-in ${inCartQty > 0 ? `(${walkInTotal} total)` : 'left'}`}
                      </span>
                    </span>
                    <span className="hidden sm:inline font-mono text-[11px] text-[#765F59] tabular-nums">
                      {onlinePool} online
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right 4 columns: Contiguous Checkout & Cart Rail */}
      <aside
        ref={checkoutRef}
        className="lg:col-span-4 lg:sticky lg:top-20 rounded-2xl border border-[#EBDCCB] bg-white p-5"
      >
        <div className="flex items-center justify-between border-b border-[#F3E9DB] pb-3.5">
          <div className="flex items-center gap-2">
            <ShoppingBag className="h-4.5 w-4.5 text-[#9E1B24]" />
            <h2 className="font-display text-lg font-bold text-[#2A1815]">Counter Order</h2>
          </div>
          {cart.length > 0 && (
            <button
              type="button"
              onClick={() => setCart([])}
              className="text-xs font-medium text-[#765F59] hover:text-[#9E1B24] cursor-pointer"
            >
              Clear order
            </button>
          )}
        </div>

        {/* Cart Line Items */}
        <div className="mt-4 max-h-64 space-y-2.5 overflow-y-auto pr-1">
          {cart.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#EBDCCB] bg-[#FFFDF7] px-4 py-7 text-center">
              <p className="text-sm font-medium text-[#2A1815]">No rolls selected yet</p>
              <p className="mt-1 text-xs text-[#765F59]">
                Tap any available crepe roll or combo box on the menu to begin.
              </p>
            </div>
          ) : (
            <>
              {cart.map((item) => {
                const p = productMap.get(item.productId);
                if (!p) return null;
                const canInc = (remainingAddable[p.id] ?? 0) > 0;
                return (
                  <div
                    key={item.productId}
                    className="flex items-center justify-between gap-2 border-b border-[#F3E9DB] pb-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-[#2A1815]">{p.name}</p>
                      <p className="font-mono text-xs text-[#765F59] tabular-nums">
                        {formatCentavos(p.retailPriceCentavos)} each
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => decrementCart(item.productId)}
                        className="flex h-7 w-7 items-center justify-center rounded-md border border-[#EBDCCB] text-[#2A1815] hover:bg-[#F9F3E9] cursor-pointer"
                        aria-label={`Decrease ${p.name}`}
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="w-6 text-center font-mono text-xs font-semibold tabular-nums">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        disabled={!canInc}
                        onClick={() => addToCart(p)}
                        className="flex h-7 w-7 items-center justify-center rounded-md border border-[#EBDCCB] text-[#2A1815] hover:bg-[#F9F3E9] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                        aria-label={`Increase ${p.name}`}
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeFromCart(item.productId)}
                        className="ml-1 rounded-md p-1 text-[#765F59] hover:text-[#9E1B24] cursor-pointer"
                        aria-label={`Remove ${p.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>

        {/* Payment Method & Finalize Form */}
        <form onSubmit={handleCheckout} className="mt-4 space-y-3.5 border-t border-[#F3E9DB] pt-4">
          {subtotalCentavos > 0 && (
            <>
              <div>
                <p className="text-xs font-semibold text-[#2A1815]">Payment Tender</p>
                <div className="mt-2 grid grid-cols-3 gap-1.5">
                  {(
                    [
                      ['cash', 'Cash', Wallet],
                      ['gcash', 'GCash', Smartphone],
                      ['maya', 'Maya', CreditCard],
                    ] as const
                  ).map(([method, label, Icon]) => (
                    <button
                      key={method}
                      type="button"
                      onClick={() => setPaymentMethod(method)}
                      className={`flex items-center justify-center gap-1.5 rounded-lg border py-2 text-xs font-semibold transition-colors cursor-pointer ${
                        paymentMethod === method
                          ? 'border-[#9E1B24] bg-[#9E1B24] text-white'
                          : 'border-[#EBDCCB] bg-[#FFFDF7] text-[#2A1815] hover:bg-[#F9F3E9]'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {(paymentMethod === 'gcash' || paymentMethod === 'maya') && (
                <div>
                  <label
                    htmlFor="pos-ewallet-ref"
                    className="block text-xs font-medium text-[#765F59]"
                  >
                    {paymentMethod === 'gcash' ? 'GCash' : 'Maya'} Reference Number
                  </label>
                  <input
                    id="pos-ewallet-ref"
                    type="text"
                    required
                    value={paymentReference}
                    onChange={(e) => setPaymentReference(e.target.value)}
                    placeholder={paymentMethod === 'gcash' ? 'GC-9012345678' : 'MY-8841209311'}
                    className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-3 py-2 font-mono text-xs text-[#2A1815] focus:border-[#4B77BE] focus:outline-none"
                  />
                </div>
              )}
            </>
          )}

          <div className="space-y-1.5 rounded-xl bg-[#F9F3E9] p-3.5 text-sm">
            <div className="flex items-center justify-between text-xs text-[#765F59]">
              <span>Paid Items</span>
              <span className="font-mono tabular-nums">{formatCentavos(subtotalCentavos)}</span>
            </div>
            <div className="flex items-center justify-between border-t border-[#EBDCCB] pt-2 text-base font-bold text-[#2A1815]">
              <span>Total Due</span>
              <span className="font-mono text-[#9E1B24] tabular-nums">
                {formatCentavos(subtotalCentavos)}
              </span>
            </div>
          </div>

          <button
            type="submit"
            disabled={
              submitting ||
              cart.length === 0 ||
              ((paymentMethod === 'gcash' || paymentMethod === 'maya') &&
                subtotalCentavos > 0 &&
                paymentReference.trim().length < 4)
            }
            className="w-full rounded-xl bg-[#9E1B24] py-3 text-sm font-semibold text-white transition-colors hover:bg-[#82141C] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
          >
            {submitting
              ? 'Posting Ledger Entry...'
              : isOffline
                ? `Queue Offline Sale · ${formatCentavos(subtotalCentavos)}`
                : `Complete Sale & Post Ledger · ${formatCentavos(subtotalCentavos)}`}
          </button>
        </form>
      </aside>

      {/* Mobile/Tablet Sticky Quick Checkout Bar (hidden on lg:+ where Counter Order is on the right) */}
      {totalCartItemsCount > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-[#EBDCCB] bg-[#FFFDF7]/95 px-3 py-2.5 shadow-[0_-6px_20px_rgba(42,24,21,0.12)] backdrop-blur-md lg:hidden">
          <div className="mx-auto flex max-w-2xl items-center justify-between gap-2">
            <button
              type="button"
              onClick={() =>
                checkoutRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }
              className="flex min-w-0 items-center gap-2 rounded-xl border border-[#EBDCCB] bg-white px-2.5 py-2 text-left active:scale-[0.98] cursor-pointer"
            >
              <span className="flex h-6 min-w-6 items-center justify-center rounded-md bg-[#9E1B24]/10 px-1.5 font-mono text-xs font-bold text-[#9E1B24] tabular-nums">
                {totalCartItemsCount}
              </span>
              <div className="min-w-0">
                <p className="text-[10px] font-medium leading-none text-[#765F59]">View Order</p>
                <p className="mt-0.5 font-mono text-xs font-bold text-[#2A1815] tabular-nums">
                  {formatCentavos(subtotalCentavos)}
                </p>
              </div>
            </button>

            <button
              type="button"
              disabled={submitting}
              onClick={() => void submitOrder()}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#9E1B24] px-4 py-2.5 text-xs font-bold text-white shadow-sm active:scale-[0.99] disabled:opacity-50 cursor-pointer"
            >
              <ShoppingBag className="h-4 w-4 shrink-0" />
              <span className="truncate">
                {submitting
                  ? 'Posting...'
                  : (paymentMethod === 'gcash' || paymentMethod === 'maya') &&
                      subtotalCentavos > 0 &&
                      paymentReference.trim().length < 4
                    ? 'Enter Payment Ref →'
                    : `Quick Checkout · ${formatCentavos(subtotalCentavos)}`}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Receipt & Posted Double-Entry Journal Modal */}
      {receipt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2A1815]/50 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-[#EBDCCB] bg-[#FFFDF7] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="h-6 w-6 text-[#15803D]" />
                <div>
                  <h3 className="font-display text-xl font-bold text-[#2A1815]">
                    {receipt.isOfflineQueued ? 'Saved Offline — Pending Sync' : 'Sale Posted to Ledger'}
                  </h3>
                  <p className="font-mono text-xs text-[#765F59]">
                    {receipt.receiptCode}
                    {receipt.entryNumber ? ` · Journal ${receipt.entryNumber}` : ' · Pending Sync'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReceipt(null)}
                className="rounded-lg p-1 text-[#765F59] hover:bg-[#F9F3E9] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 rounded-xl border border-[#EBDCCB] bg-white p-4">
              <p className="text-xs font-semibold text-[#765F59]">Order Summary</p>
              <div className="mt-2 space-y-1.5 text-sm">
                {receipt.items.map((item, idx) => (
                  <div key={idx} className="flex items-center justify-between">
                    <span className={item.isFreeLoyalty ? 'font-medium text-[#9E1B24]' : 'text-[#2A1815]'}>
                      {item.quantity}× {item.name}
                    </span>
                    <span className="font-mono text-xs font-semibold tabular-nums">
                      {formatCentavos(item.lineTotalCentavos)}
                    </span>
                  </div>
                ))}
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-[#F3E9DB] pt-2.5 font-semibold">
                <span>Total Tendered</span>
                <span className="font-mono text-[#9E1B24] tabular-nums">
                  {formatCentavos(receipt.paidTotalCentavos)}
                </span>
              </div>
            </div>

            {receipt.journalLines && receipt.journalLines.length > 0 && (
              <div className="mt-4 rounded-xl border border-[#EBDCCB] bg-white p-4">
                <p className="text-xs font-semibold text-[#4B77BE]">
                  Immutable Double-Entry Journal Lines (PHP)
                </p>
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[#F3E9DB] text-[#765F59]">
                        <th className="py-1.5 font-medium">Account</th>
                        <th className="py-1.5 text-right font-medium">Debit</th>
                        <th className="py-1.5 text-right font-medium">Credit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F9F3E9] font-mono tabular-nums">
                      {receipt.journalLines.map((l, idx) => (
                        <tr key={idx}>
                          <td className="py-1.5 pr-2 font-sans text-[#2A1815]">
                            <span className="font-mono text-[11px] text-[#765F59]">{l.accountCode}</span>{' '}
                            {l.accountName}
                          </td>
                          <td className="py-1.5 text-right text-[#2A1815]">
                            {l.debitCentavos > 0 ? formatCentavos(l.debitCentavos) : '—'}
                          </td>
                          <td className="py-1.5 text-right text-[#2A1815]">
                            {l.creditCentavos > 0 ? formatCentavos(l.creditCentavos) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => setReceipt(null)}
              className="mt-5 w-full rounded-xl bg-[#9E1B24] py-2.5 text-sm font-semibold text-white hover:bg-[#82141C] cursor-pointer"
            >
              Next Customer
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
