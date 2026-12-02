import React, { useMemo, useState } from 'react';
import {
  Check,
  Edit3,
  ImagePlus,
  Plus,
  Search,
  Sparkles,
  Trash2,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import {
  formatCentavos,
  type Product,
} from '../shared/types.ts';

interface MenuEditorWorkspaceProps {
  products: Product[];
  onAddProduct: (input: {
    sku: string;
    name: string;
    category: 'single_roll' | 'combo_box';
    retailPriceCentavos: number;
    unitCostCentavos: number;
    defaultShelfLifeHours: number;
    accentColor: string;
    imageUrl?: string | null;
    components?: { componentProductId: string; requiredQty: number }[];
  }) => Promise<boolean>;
  onUpdateProduct: (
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
  ) => Promise<boolean>;
  onDeleteProduct: (productId: string) => Promise<boolean>;
}

/**
 * Resizes and compresses a picked image file to a compact offline JPEG data URL (~30KB)
 * so custom product photos persist inside local SQLite and JSON Device Handoff backups.
 */
async function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image format.'));
      img.onload = () => {
        const maxW = 640;
        const maxH = 480;
        let { width, height } = img;
        const scale = Math.min(1, maxW / width, maxH / height);
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas unavailable.'));
          return;
        }
        ctx.fillStyle = '#FFFDF7';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export const MenuEditorWorkspace: React.FC<MenuEditorWorkspaceProps> = ({
  products,
  onAddProduct,
  onUpdateProduct,
  onDeleteProduct,
}) => {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'single_roll' | 'combo_box'>('all');

  // Inline editing state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editPricePesos, setEditPricePesos] = useState('');
  const [editCostPesos, setEditCostPesos] = useState('');
  const [editShelfHours, setEditShelfHours] = useState('');
  const [editImageUrl, setEditImageUrl] = useState<string | null>(null);
  const [editImageDirty, setEditImageDirty] = useState(false);
  const [editComponents, setEditComponents] = useState<
    { componentProductId: string; requiredQty: number }[]
  >([]);
  const [savingEdit, setSavingEdit] = useState(false);

  // Confirm delete state
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Add item modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [newCategory, setNewCategory] = useState<'single_roll' | 'combo_box'>('single_roll');
  const [newSku, setNewSku] = useState('');
  const [newName, setNewName] = useState('');
  const [newPricePesos, setNewPricePesos] = useState('290');
  const [newCostPesos, setNewCostPesos] = useState('135');
  const [newShelfHours, setNewShelfHours] = useState('18');
  const [newAccent, setNewAccent] = useState('#9E1B24');
  const [newImageUrl, setNewImageUrl] = useState<string | null>(null);
  const [comboComponents, setComboComponents] = useState<
    { componentProductId: string; requiredQty: number }[]
  >([]);
  const [savingAdd, setSavingAdd] = useState(false);

  const singleRolls = useMemo(
    () => products.filter((p) => p.category === 'single_roll'),
    [products]
  );

  const productNameById = useMemo(
    () => new Map(products.map((p) => [p.id, p.name])),
    [products]
  );

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q);
    });
  }, [products, categoryFilter, search]);

  const startEdit = (p: Product) => {
    setConfirmDeleteId(null);
    setEditingId(p.id);
    setEditName(p.name);
    setEditPricePesos(String(Math.round(p.retailPriceCentavos / 100)));
    setEditCostPesos(String(Math.round(p.unitCostCentavos / 100)));
    setEditShelfHours(String(p.defaultShelfLifeHours));
    setEditImageUrl(p.imageUrl);
    setEditImageDirty(false);
    setEditComponents(
      p.category === 'combo_box'
        ? (p.components ?? []).map((c) => ({
            componentProductId: c.componentProductId,
            requiredQty: c.requiredQty,
          }))
        : []
    );
  };

  const cancelEdit = () => {
    setEditingId(null);
  };

  const handleSaveEdit = async (p: Product) => {
    const pricePesos = Math.round(Number(editPricePesos));
    const costPesos = Math.round(Number(editCostPesos));
    if (!editName.trim() || !Number.isFinite(pricePesos) || pricePesos <= 0) return;
    if (p.category === 'combo_box' && editComponents.length === 0) return;

    setSavingEdit(true);
    try {
      const payload: Parameters<MenuEditorWorkspaceProps['onUpdateProduct']>[1] = {
        name: editName.trim(),
        retailPriceCentavos: pricePesos * 100,
        unitCostCentavos: Math.max(0, Number.isFinite(costPesos) ? costPesos : 0) * 100,
        defaultShelfLifeHours: Math.max(1, Math.min(72, Math.round(Number(editShelfHours) || 18))),
      };
      if (editImageDirty) {
        payload.imageUrl = editImageUrl;
      }
      if (p.category === 'combo_box') {
        payload.components = editComponents;
      }
      const ok = await onUpdateProduct(p.id, payload);
      if (ok) setEditingId(null);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async (productId: string) => {
    setDeletingId(productId);
    try {
      const ok = await onDeleteProduct(productId);
      if (ok) setConfirmDeleteId(null);
    } finally {
      setDeletingId(null);
    }
  };

  const openAddModal = () => {
    setNewCategory('single_roll');
    setNewSku('');
    setNewName('');
    setNewPricePesos('290');
    setNewCostPesos('135');
    setNewShelfHours('18');
    setNewAccent('#9E1B24');
    setNewImageUrl(null);
    setComboComponents([{ componentProductId: singleRolls[0]?.id ?? '', requiredQty: 1 }]);
    setShowAddModal(true);
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const pricePesos = Math.round(Number(newPricePesos));
    const costPesos = Math.round(Number(newCostPesos));
    if (!newName.trim() || !Number.isFinite(pricePesos) || pricePesos <= 0) return;

    const autoSku =
      newSku.trim().toUpperCase() ||
      `DR-${newName
        .trim()
        .replace(/[^A-Za-z0-9]/g, '')
        .slice(0, 6)
        .toUpperCase()}-${String(Date.now()).slice(-3)}`;

    setSavingAdd(true);
    try {
      const ok = await onAddProduct({
        sku: autoSku,
        name: newName.trim(),
        category: newCategory,
        retailPriceCentavos: pricePesos * 100,
        unitCostCentavos: newCategory === 'single_roll' ? Math.max(0, costPesos) * 100 : 0,
        defaultShelfLifeHours: Math.max(2, Math.min(72, Math.round(Number(newShelfHours) || 18))),
        accentColor: newAccent,
        imageUrl: newImageUrl,
        components: newCategory === 'combo_box' ? comboComponents : undefined,
      });
      if (ok) setShowAddModal(false);
    } finally {
      setSavingAdd(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-semibold tracking-wide text-[#4B77BE]">
            Storefront Catalog · Prices, Photos &amp; Combos
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#9E1B24] lowercase">
            menu editor
          </h1>
          <p className="mt-0.5 text-sm text-[#765F59]">
            Edit item prices, custom photos, combo box rolls, add new items, or remove items from Counter POS.
          </p>
        </div>

        <button
          type="button"
          onClick={openAddModal}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#9E1B24] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#82141C] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          Add Menu Item
        </button>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#765F59]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search menu item or SKU..."
            className="w-full rounded-lg border border-[#EBDCCB] bg-white py-2 pl-9 pr-3 text-base sm:text-sm text-[#2A1815] placeholder:text-[#765F59]/70 focus:border-[#4B77BE] focus:outline-none"
          />
        </div>

        <div className="inline-flex items-center rounded-lg border border-[#EBDCCB] bg-[#F9F3E9] p-1 self-start">
          {(
            [
              ['all', `All (${products.length})`],
              ['single_roll', `Crepe Rolls (${singleRolls.length})`],
              ['combo_box', `Combos (${products.length - singleRolls.length})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setCategoryFilter(key)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                categoryFilter === key
                  ? 'bg-white text-[#9E1B24] shadow-xs'
                  : 'text-[#765F59] hover:text-[#2A1815]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Menu Items List */}
      <div className="overflow-hidden rounded-2xl border border-[#EBDCCB] bg-white">
        <div className="flex items-center justify-between border-b border-[#F3E9DB] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <UtensilsCrossed className="h-4 w-4 text-[#9E1B24]" />
            <h2 className="font-display text-base sm:text-lg font-bold text-[#2A1815]">
              Active Menu Items ({filteredProducts.length})
            </h2>
          </div>
          <span className="text-xs text-[#765F59]">Prices in PHP (₱)</span>
        </div>

        <div className="divide-y divide-[#F3E9DB]">
          {filteredProducts.map((p) => {
            const isEditing = editingId === p.id;
            const isConfirmingDelete = confirmDeleteId === p.id;

            return (
              <div
                key={p.id}
                className="flex flex-col gap-3 px-4 py-3.5 sm:px-5 hover:bg-[#FFFDF7]"
              >
                {isEditing ? (
                  <div className="space-y-3 rounded-xl border border-[#4B77BE]/30 bg-[#FFFDF7] p-3.5">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                      <div className="flex-1">
                        <label className="block text-[11px] font-semibold text-[#765F59]">Item Name</label>
                        <input
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-[#4B77BE] bg-white px-3 py-1.5 text-base sm:text-sm font-semibold text-[#2A1815] focus:outline-none"
                        />
                      </div>
                      <div className="grid grid-cols-3 gap-2 sm:flex sm:items-end">
                        <div>
                          <label className="block text-[11px] font-semibold text-[#765F59]">Price (₱)</label>
                          <input
                            type="number"
                            min="1"
                            step="1"
                            value={editPricePesos}
                            onChange={(e) => setEditPricePesos(e.target.value)}
                            className="mt-1 w-full sm:w-24 rounded-lg border border-[#4B77BE] bg-white px-2.5 py-1.5 font-mono text-base sm:text-sm text-[#2A1815] focus:outline-none"
                          />
                        </div>
                        {p.category === 'single_roll' ? (
                          <div>
                            <label className="block text-[11px] font-semibold text-[#765F59]">Cost (₱)</label>
                            <input
                              type="number"
                              min="0"
                              step="1"
                              value={editCostPesos}
                              onChange={(e) => setEditCostPesos(e.target.value)}
                              className="mt-1 w-full sm:w-24 rounded-lg border border-[#EBDCCB] bg-white px-2.5 py-1.5 font-mono text-base sm:text-sm text-[#2A1815] focus:border-[#4B77BE] focus:outline-none"
                            />
                          </div>
                        ) : (
                          <div>
                            <label className="block text-[11px] font-semibold text-[#765F59]">Cost</label>
                            <div className="mt-1 rounded-lg border border-[#EBDCCB] bg-[#F9F3E9] px-2.5 py-1.5 text-xs text-[#765F59]">
                              Auto-summed
                            </div>
                          </div>
                        )}
                        <div>
                          <label className="block text-[11px] font-semibold text-[#765F59]">Shelf (h)</label>
                          <input
                            type="number"
                            min="1"
                            max="72"
                            value={editShelfHours}
                            onChange={(e) => setEditShelfHours(e.target.value)}
                            className="mt-1 w-full sm:w-20 rounded-lg border border-[#EBDCCB] bg-white px-2.5 py-1.5 font-mono text-base sm:text-sm text-[#2A1815] focus:border-[#4B77BE] focus:outline-none"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Product Photo Uploader in Edit Mode */}
                    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#EBDCCB] bg-white p-2.5">
                      {editImageUrl ? (
                        <img
                          src={editImageUrl}
                          alt={editName}
                          className="h-12 w-16 rounded-md object-cover border border-[#EBDCCB]"
                        />
                      ) : (
                        <div className="flex h-12 w-16 items-center justify-center rounded-md border border-dashed border-[#EBDCCB] bg-[#F9F3E9] text-[#765F59]">
                          <ImagePlus className="h-4 w-4" />
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="inline-flex items-center gap-1.5 rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-3 py-1.5 text-xs font-semibold text-[#4B77BE] hover:bg-[#F9F3E9] cursor-pointer">
                          <ImagePlus className="h-3.5 w-3.5" />
                          {editImageUrl ? 'Replace Photo' : 'Attach Photo'}
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              if (!file) return;
                              try {
                                const dataUrl = await compressImageToDataUrl(file);
                                setEditImageUrl(dataUrl);
                                setEditImageDirty(true);
                              } catch {
                                // Ignore invalid image files
                              }
                            }}
                          />
                        </label>
                        {editImageUrl && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditImageUrl(null);
                              setEditImageDirty(true);
                            }}
                            className="rounded-lg border border-[#EBDCCB] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#B91C1C] hover:bg-[#FAF5F2] cursor-pointer"
                          >
                            Remove Photo
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Combo Box Component Rolls Editor */}
                    {p.category === 'combo_box' && (
                      <div className="space-y-2 rounded-lg border border-[#EBDCCB] bg-white p-3">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-[#2A1815]">
                            Combo Box Component Rolls
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setEditComponents((prev) => [
                                ...prev,
                                { componentProductId: singleRolls[0]?.id ?? '', requiredQty: 1 },
                              ])
                            }
                            className="text-xs font-semibold text-[#4B77BE] hover:underline cursor-pointer"
                          >
                            + Add roll
                          </button>
                        </div>
                        {editComponents.map((c, idx) => (
                          <div key={idx} className="flex items-center gap-2">
                            <select
                              value={c.componentProductId}
                              onChange={(e) =>
                                setEditComponents((prev) =>
                                  prev.map((row, i) =>
                                    i === idx ? { ...row, componentProductId: e.target.value } : row
                                  )
                                )
                              }
                              className="flex-1 rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-2.5 py-1.5 text-base sm:text-xs"
                            >
                              {singleRolls.map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.name}
                                </option>
                              ))}
                            </select>
                            <input
                              type="number"
                              min={1}
                              max={24}
                              value={c.requiredQty}
                              onChange={(e) =>
                                setEditComponents((prev) =>
                                  prev.map((row, i) =>
                                    i === idx
                                      ? { ...row, requiredQty: Math.max(1, Number(e.target.value) || 1) }
                                      : row
                                  )
                                )
                              }
                              className="w-16 rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-2 py-1.5 text-center font-mono text-base sm:text-xs"
                            />
                            {editComponents.length > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setEditComponents((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="p-1 text-[#765F59] hover:text-[#9E1B24] cursor-pointer"
                                aria-label="Remove component roll"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={cancelEdit}
                        className="rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 text-xs font-semibold text-[#765F59] hover:bg-[#F9F3E9] cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={savingEdit}
                        onClick={() => void handleSaveEdit(p)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#15803D] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#166534] disabled:opacity-50 cursor-pointer"
                      >
                        <Check className="h-3.5 w-3.5" />
                        {savingEdit ? 'Saving...' : 'Save Changes'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3 min-w-0">
                      {p.imageUrl ? (
                        <img
                          src={p.imageUrl}
                          alt={p.name}
                          className="h-10 w-12 shrink-0 rounded-lg object-cover border border-[#EBDCCB]"
                        />
                      ) : (
                        <span
                          className="h-3 w-3 shrink-0 rounded-full ml-1.5 mr-1.5"
                          style={{ backgroundColor: p.accentColor }}
                          aria-hidden="true"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="font-display text-sm sm:text-base font-bold text-[#2A1815] lowercase">
                            {p.name}
                          </p>
                          <span className="rounded-md bg-[#F9F3E9] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#765F59]">
                            {p.sku}
                          </span>
                          <span className="text-[11px] text-[#765F59]">
                            {p.category === 'combo_box' ? 'Combo Box' : 'Single Roll'}
                          </span>
                        </div>
                        <p className="mt-0.5 font-mono text-xs text-[#765F59] tabular-nums">
                          Price: <strong className="text-[#9E1B24]">{formatCentavos(p.retailPriceCentavos)}</strong>
                          {' · '}Cost: {formatCentavos(p.unitCostCentavos)}
                          {' · '}Shelf life: {p.defaultShelfLifeHours}h
                        </p>
                        {p.category === 'combo_box' && p.components && p.components.length > 0 && (
                          <p className="mt-0.5 text-[11px] text-[#765F59]">
                            Includes:{' '}
                            {p.components
                              .map(
                                (c) =>
                                  `${c.requiredQty}× ${productNameById.get(c.componentProductId) ?? c.componentProductId}`
                              )
                              .join(', ')}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {isConfirmingDelete ? (
                        <>
                          <button
                            type="button"
                            disabled={deletingId === p.id}
                            onClick={() => void handleConfirmDelete(p.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#B91C1C] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#991B1B] disabled:opacity-50 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            {deletingId === p.id ? 'Removing...' : 'Confirm Remove'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-lg border border-[#EBDCCB] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#765F59] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => startEdit(p)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#EBDCCB] bg-white px-3 py-1.5 text-xs font-semibold text-[#4B77BE] hover:bg-[#F9F3E9] cursor-pointer"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(null);
                              setConfirmDeleteId(p.id);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#EBDCCB] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#B91C1C] hover:bg-[#FAF5F2] cursor-pointer"
                            aria-label={`Remove ${p.name}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Remove
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Add Menu Item Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2A1815]/50 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-[#EBDCCB] bg-[#FFFDF7] p-6 shadow-2xl">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="font-display text-xl font-bold text-[#9E1B24]">
                  Add New Menu Item
                </h3>
                <p className="mt-0.5 text-xs text-[#765F59]">
                  Add a new crepe roll flavor or combo gift box with an optional photo.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1 text-[#765F59] hover:bg-[#F9F3E9] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleAddSubmit} className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-2 rounded-lg border border-[#EBDCCB] bg-[#F9F3E9] p-1">
                <button
                  type="button"
                  onClick={() => setNewCategory('single_roll')}
                  className={`rounded-md py-1.5 text-xs font-semibold cursor-pointer ${
                    newCategory === 'single_roll' ? 'bg-white text-[#9E1B24] shadow-xs' : 'text-[#765F59]'
                  }`}
                >
                  Single Crepe Roll
                </button>
                <button
                  type="button"
                  onClick={() => setNewCategory('combo_box')}
                  className={`rounded-md py-1.5 text-xs font-semibold cursor-pointer ${
                    newCategory === 'combo_box' ? 'bg-white text-[#9E1B24] shadow-xs' : 'text-[#765F59]'
                  }`}
                >
                  Combo Gift Box
                </button>
              </div>

              {/* Optional Product Photo Upload */}
              <div className="flex items-center gap-3 rounded-xl border border-[#EBDCCB] bg-white p-3">
                {newImageUrl ? (
                  <img
                    src={newImageUrl}
                    alt="New item preview"
                    className="h-14 w-20 rounded-lg object-cover border border-[#EBDCCB]"
                  />
                ) : (
                  <div className="flex h-14 w-20 items-center justify-center rounded-lg border border-dashed border-[#EBDCCB] bg-[#F9F3E9] text-[#765F59]">
                    <ImagePlus className="h-5 w-5" />
                  </div>
                )}
                <div className="flex flex-1 flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-3 py-1.5 text-xs font-semibold text-[#4B77BE] hover:bg-[#F9F3E9] cursor-pointer">
                    <ImagePlus className="h-3.5 w-3.5" />
                    {newImageUrl ? 'Change Photo' : 'Attach Photo (optional)'}
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        try {
                          const dataUrl = await compressImageToDataUrl(file);
                          setNewImageUrl(dataUrl);
                        } catch {
                          // Ignore invalid image files
                        }
                      }}
                    />
                  </label>
                  {newImageUrl && (
                    <button
                      type="button"
                      onClick={() => setNewImageUrl(null)}
                      className="rounded-lg border border-[#EBDCCB] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#B91C1C] cursor-pointer"
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">Item Name</label>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder={newCategory === 'combo_box' ? 'Duo Mango & Berry Box' : 'Matcha & Cream'}
                    className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 text-base sm:text-xs focus:border-[#4B77BE] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">
                    SKU Code <span className="font-normal text-[#765F59]">(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={newSku}
                    onChange={(e) => setNewSku(e.target.value)}
                    placeholder={newCategory === 'combo_box' ? 'DR-BOX-02' : 'DR-MTC-CRM'}
                    className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 font-mono text-base sm:text-xs uppercase focus:border-[#4B77BE] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">Price (₱)</label>
                  <input
                    type="number"
                    step="1"
                    min="1"
                    required
                    value={newPricePesos}
                    onChange={(e) => setNewPricePesos(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 font-mono text-base sm:text-xs focus:border-[#4B77BE] focus:outline-none"
                  />
                </div>
                {newCategory === 'single_roll' ? (
                  <div>
                    <label className="block text-xs font-semibold text-[#2A1815]">Unit Cost (₱)</label>
                    <input
                      type="number"
                      step="1"
                      min="0"
                      required
                      value={newCostPesos}
                      onChange={(e) => setNewCostPesos(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 font-mono text-base sm:text-xs focus:border-[#4B77BE] focus:outline-none"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block text-xs font-semibold text-[#2A1815]">Unit Cost</label>
                    <div className="mt-1 rounded-lg border border-[#EBDCCB] bg-[#F9F3E9] px-3 py-2 text-xs text-[#765F59]">
                      Auto-summed
                    </div>
                  </div>
                )}
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">Shelf Life (h)</label>
                  <input
                    type="number"
                    min="2"
                    max="72"
                    value={newShelfHours}
                    onChange={(e) => setNewShelfHours(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#EBDCCB] bg-white px-3 py-2 font-mono text-base sm:text-xs focus:border-[#4B77BE] focus:outline-none"
                  />
                </div>
              </div>

              {newCategory === 'single_roll' && (
                <div>
                  <label className="block text-xs font-semibold text-[#2A1815]">Accent Color</label>
                  <div className="mt-1.5 flex items-center gap-2">
                    {['#9E1B24', '#15803D', '#7C3AED', '#F59E0B', '#4B77BE', '#B45309'].map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        onClick={() => setNewAccent(hex)}
                        className={`h-7 w-7 rounded-full border-2 cursor-pointer ${
                          newAccent === hex ? 'border-[#2A1815] scale-110' : 'border-transparent'
                        }`}
                        style={{ backgroundColor: hex }}
                        aria-label={`Select accent color ${hex}`}
                      />
                    ))}
                  </div>
                </div>
              )}

              {newCategory === 'combo_box' && (
                <div className="space-y-2 rounded-xl border border-[#EBDCCB] bg-white p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#2A1815]">
                      Included Crepe Rolls
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setComboComponents((prev) => [
                          ...prev,
                          { componentProductId: singleRolls[0]?.id ?? '', requiredQty: 1 },
                        ])
                      }
                      className="text-xs font-semibold text-[#4B77BE] hover:underline cursor-pointer"
                    >
                      + Add roll
                    </button>
                  </div>
                  {comboComponents.map((c, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <select
                        value={c.componentProductId}
                        onChange={(e) =>
                          setComboComponents((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, componentProductId: e.target.value } : row
                            )
                          )
                        }
                        className="flex-1 rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-2.5 py-1.5 text-base sm:text-xs"
                      >
                        {singleRolls.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min={1}
                        max={24}
                        value={c.requiredQty}
                        onChange={(e) =>
                          setComboComponents((prev) =>
                            prev.map((row, i) =>
                              i === idx
                                ? { ...row, requiredQty: Math.max(1, Number(e.target.value) || 1) }
                                : row
                            )
                          )
                        }
                        className="w-16 rounded-lg border border-[#EBDCCB] bg-[#FFFDF7] px-2 py-1.5 text-center font-mono text-base sm:text-xs"
                      />
                      {comboComponents.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setComboComponents((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1 text-[#765F59] hover:text-[#9E1B24] cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-lg border border-[#EBDCCB] bg-white px-4 py-2 text-xs font-semibold text-[#765F59] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingAdd}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#9E1B24] px-4 py-2 text-xs font-semibold text-white hover:bg-[#82141C] disabled:opacity-45 cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {savingAdd ? 'Saving...' : 'Add to Menu'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
