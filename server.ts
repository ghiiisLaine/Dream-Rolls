import express from 'express';
import path from 'path';
import { z } from 'zod';
import {
  completePreOrderPickup,
  createCustomProduct,
  createKitchenBatchRun,
  createPreOrder,
  createProductionBatch,
  deleteProduct,
  disposeBatchSpoilage,
  DomainError,
  executePosSale,
  exportFullDatabaseBackup,
  getStoreSnapshot,
  importFullDatabaseBackup,
  reallocateBatchPool,
  reallocateSkuOnlineToWalkIn,
  resetStoreTransactions,
  simulateTerminal2Sale,
  sqlite,
  updateProduct,
} from './server/db.ts';
import { generateDreamRollsExcelBuffer } from './server/excelExport.ts';
import type { FullBackupBundle } from './src/shared/types.ts';

const phMobileSchema = z.string().regex(/^09\d{9}$/, 'Must be an 11-digit Philippine mobile number starting with 09');

const posSaleSchema = z.object({
  idempotencyKey: z.string().min(8),
  items: z.array(
    z.object({
      productId: z.string().min(1),
      quantity: z.number().int().positive().max(100),
    })
  ),
  paymentMethod: z.enum(['cash', 'gcash', 'maya']),
  paymentReference: z.string().max(64).optional(),
  customerMobile: phMobileSchema.optional().or(z.literal('')),
  customerName: z.string().max(80).optional(),
  redeemFreeRollProductId: z.string().nullable().optional(),
  operatorName: z.string().min(1).max(80).default('Counter Terminal 1'),
});

const preorderSchema = z.object({
  idempotencyKey: z.string().min(8),
  customerName: z.string().min(2).max(80),
  customerMobile: phMobileSchema,
  channel: z.enum(['instagram_dm', 'facebook_dm', 'web_form']),
  paymentProvider: z.enum(['gcash', 'maya']),
  paymentReference: z.string().min(4).max(64),
  pickupWindow: z.string().min(2).max(60),
  items: z
    .array(
      z.object({
        productId: z.string().min(1),
        quantity: z.number().int().positive().max(50),
      })
    )
    .min(1),
  operatorName: z.string().min(1).max(80).default('Social Orders Desk'),
});

const pickupCompleteSchema = z.object({
  idempotencyKey: z.string().min(8),
  verifiedReference: z.string().max(64).default(''),
  operatorName: z.string().min(1).max(80).default('Counter Terminal 1'),
});

const batchCreateSchema = z.object({
  productId: z.string().min(1),
  walkInAllocated: z.number().int().min(0).max(500),
  onlineAllocated: z.number().int().min(0).max(500),
  shelfLifeHours: z.number().int().min(1).max(72),
  unitCostCentavos: z.number().int().min(100).max(500000).optional(),
  notes: z.string().max(180).optional(),
  operatorName: z.string().min(1).max(80).default('Kitchen Lead'),
});

const batchReallocateSchema = z.object({
  direction: z.enum(['online_to_walkin', 'walkin_to_online']),
  quantity: z.number().int().positive().max(500),
});

const batchDisposeSchema = z.object({
  pool: z.enum(['all', 'walk_in', 'online']).default('all'),
  reason: z.string().min(3).max(160),
  operatorName: z.string().min(1).max(80).default('Kitchen Lead'),
});

const customProductSchema = z.object({
  sku: z.string().min(3).max(24),
  name: z.string().min(2).max(80),
  category: z.enum(['single_roll', 'combo_box']),
  retailPriceCentavos: z.number().int().positive().max(5000000),
  unitCostCentavos: z.number().int().min(0).max(5000000),
  defaultShelfLifeHours: z.number().int().min(2).max(72).default(18),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#9E1B24'),
  imageUrl: z.string().max(2_000_000).nullable().optional(),
  components: z
    .array(
      z.object({
        componentProductId: z.string().min(1),
        requiredQty: z.number().int().positive().max(24),
      })
    )
    .optional(),
});

const kitchenBatchRunSchema = z.object({
  runLabel: z.string().min(2).max(120).default('Kitchen Production Run'),
  operatorName: z.string().min(1).max(80).default('Kitchen Lead — Chiller'),
  entries: z
    .array(
      z.object({
        productId: z.string().min(1),
        walkInAllocated: z.number().int().min(0).max(500),
        onlineAllocated: z.number().int().min(0).max(500),
        shelfLifeHours: z.number().int().min(2).max(72).default(18),
        unitCostCentavos: z.number().int().min(100).max(500000).optional(),
        notes: z.string().max(180).optional(),
      })
    )
    .min(1)
    .max(50),
});

const backupImportSchema = z.object({
  schemaVersion: z.literal('dreamrolls-backup-v1'),
  exportedAt: z.string().min(4).max(64),
  storeName: z.string().max(120).optional().default('Dream Rolls — Sta. Mesa, Manila'),
  exportedBy: z.string().max(100).optional().default('Unknown Terminal'),
  integrity: z
    .object({
      totalDebitsCentavos: z.number().int().min(0),
      totalCreditsCentavos: z.number().int().min(0),
      isBalanced: z.boolean(),
    })
    .optional(),
  tables: z.object({
    accounts: z.array(z.record(z.string(), z.unknown())).min(1),
    products: z.array(z.record(z.string(), z.unknown())).min(1),
    combo_components: z.array(z.record(z.string(), z.unknown())).default([]),
    production_batches: z.array(z.record(z.string(), z.unknown())).default([]),
    customers: z.array(z.record(z.string(), z.unknown())).default([]),
    journal_entries: z.array(z.record(z.string(), z.unknown())).default([]),
    journal_lines: z.array(z.record(z.string(), z.unknown())).default([]),
    loyalty_events: z.array(z.record(z.string(), z.unknown())).default([]),
    preorders: z.array(z.record(z.string(), z.unknown())).default([]),
    idempotency_receipts: z.array(z.record(z.string(), z.unknown())).default([]),
  }),
  outbox: z.array(z.record(z.string(), z.unknown())).optional(),
});

const pngDataUrlSchema = z
  .string()
  .max(4_000_000)
  .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, 'Invalid PNG chart payload')
  .optional();

const excelExportSchema = z.object({
  charts: z
    .object({
      inventoryPng: pngDataUrlSchema,
      financialPng: pngDataUrlSchema,
      shelfLifePng: pngDataUrlSchema,
    })
    .optional(),
});

function handleApiError(res: express.Response, err: unknown) {
  if (err instanceof DomainError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      details: err.details,
    });
  }
  if (err instanceof z.ZodError) {
    return res.status(400).json({
      error: err.issues[0]?.message || 'Invalid request payload',
      code: 'VALIDATION_ERROR',
      details: err.issues,
    });
  }
  console.error('API Error:', err);
  return res.status(500).json({
    error: 'Internal server error processing transaction.',
    code: 'INTERNAL_ERROR',
  });
}

export function createApiApp() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  // Health / Bootstrap Snapshot
  app.get('/api/snapshot', (_req, res) => {
    try {
      res.json(getStoreSnapshot());
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Lookup customer by 11-digit mobile
  app.get('/api/customers/:mobile', (req, res) => {
    try {
      const mobile = phMobileSchema.parse(req.params.mobile);
      const row = sqlite.prepare('SELECT * FROM customers WHERE mobile = ?').get(mobile) as any;
      if (!row) {
        return res.json({ found: false, mobile });
      }
      res.json({
        found: true,
        customer: {
          id: row.id,
          mobile: row.mobile,
          name: row.name,
          stampCount: row.stamp_count,
          lifetimeRolls: row.lifetime_rolls,
          freeRollsRedeemed: row.free_rolls_redeemed,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        },
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Module A: Counter Walk-In Sale + Loyalty Stamp / Redemption
  app.post('/api/pos/sales', (req, res) => {
    try {
      const parsed = posSaleSchema.parse(req.body);
      const result = executePosSale({
        ...parsed,
        customerMobile: parsed.customerMobile || undefined,
      });
      res.status(201).json({
        ...result,
        snapshot: getStoreSnapshot(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Module A: Online Pre-Order Intake (Unearned Revenue Liability)
  app.post('/api/preorders', (req, res) => {
    try {
      const parsed = preorderSchema.parse(req.body);
      const result = createPreOrder(parsed);
      res.status(201).json({
        ...result,
        snapshot: getStoreSnapshot(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Module A: Express Pickup Queue Finalization (Clears Unearned Revenue -> Sales Revenue)
  app.post('/api/preorders/:id/pickup', (req, res) => {
    try {
      const parsed = pickupCompleteSchema.parse(req.body);
      const result = completePreOrderPickup({
        preorderId: req.params.id,
        idempotencyKey: parsed.idempotencyKey,
        verifiedReference: parsed.verifiedReference,
        operatorName: parsed.operatorName,
      });
      res.json({
        ...result,
        snapshot: getStoreSnapshot(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Back-Office: Allocate New Daily Chilled Production Batch
  app.post('/api/batches', (req, res) => {
    try {
      const parsed = batchCreateSchema.parse(req.body);
      const result = createProductionBatch(parsed);
      res.status(201).json({
        ...result,
        snapshot: getStoreSnapshot(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Back-Office: Reallocate Units Between Walk-In & Online Pools
  app.post('/api/batches/:id/reallocate', (req, res) => {
    try {
      const parsed = batchReallocateSchema.parse(req.body);
      const result = reallocateBatchPool({
        batchId: req.params.id,
        direction: parsed.direction,
        quantity: parsed.quantity,
      });
      res.json({
        ...result,
        snapshot: getStoreSnapshot(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Conflict Resolver helper: reallocate online stock to walk-in for a specific SKU
  app.post('/api/inventory/reallocate-sku', (req, res) => {
    try {
      const parsed = z
        .object({
          productId: z.string().min(1),
          quantity: z.number().int().positive().max(200),
        })
        .parse(req.body);
      const result = reallocateSkuOnlineToWalkIn(parsed.productId, parsed.quantity);
      res.json({
        ...result,
        snapshot: getStoreSnapshot(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Shelf Life Monitor: Dispose Expired / Damaged Batch Units & Write Spoilage Journal
  app.post('/api/batches/:id/dispose', (req, res) => {
    try {
      const parsed = batchDisposeSchema.parse(req.body);
      const result = disposeBatchSpoilage({
        batchId: req.params.id,
        pool: parsed.pool,
        reason: parsed.reason,
        operatorName: parsed.operatorName,
      });
      res.json({
        ...result,
        snapshot: getStoreSnapshot(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Back-Office: Add Custom Crepe Roll SKU or Combo Box
  app.post('/api/products', (req, res) => {
    try {
      const parsed = customProductSchema.parse(req.body);
      const result = createCustomProduct(parsed);
      res.status(201).json({
        ...result,
        snapshot: getStoreSnapshot(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Back-Office Menu Editor: Edit existing menu item price / name / cost / shelf life / photo / combo components
  app.put('/api/products/:id', (req, res) => {
    try {
      const parsed = z
        .object({
          name: z.string().min(2).max(80).optional(),
          retailPriceCentavos: z.number().int().positive().max(5000000).optional(),
          unitCostCentavos: z.number().int().min(0).max(5000000).optional(),
          defaultShelfLifeHours: z.number().int().min(1).max(72).optional(),
          accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
          imageUrl: z.string().max(2_000_000).nullable().optional(),
          components: z
            .array(
              z.object({
                componentProductId: z.string().min(1),
                requiredQty: z.number().int().positive().max(24),
              })
            )
            .optional(),
        })
        .parse(req.body);
      const result = updateProduct(req.params.id, parsed);
      res.json({
        ...result,
        snapshot: getStoreSnapshot(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Back-Office Menu Editor: Remove (deactivate) a menu item
  app.delete('/api/products/:id', (req, res) => {
    try {
      const result = deleteProduct(req.params.id);
      res.json({
        ...result,
        snapshot: getStoreSnapshot(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Offline Sync Conflict Test Helper: Simulates Terminal 2 selling remaining walk-in stock
  app.post('/api/sync/simulate-depletion', (req, res) => {
    try {
      const parsed = z.object({ productId: z.string().min(1) }).parse(req.body);
      const result = simulateTerminal2Sale(parsed.productId);
      res.json({
        ...result,
        snapshot: getStoreSnapshot(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Kitchen Lead: Atomic Multi-Flavor Production Batch Run
  app.post('/api/batches/kitchen-run', (req, res) => {
    try {
      const parsed = kitchenBatchRunSchema.parse(req.body);
      const result = createKitchenBatchRun(parsed);
      res.status(201).json({
        ...result,
        snapshot: getStoreSnapshot(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Device Handoff Backup: Download full verified SQLite snapshot as JSON
  app.get('/api/backup/export', (req, res) => {
    try {
      const operator =
        typeof req.query.operator === 'string' && req.query.operator.trim().length > 0
          ? req.query.operator.trim().slice(0, 80)
          : 'Counter Terminal';
      const bundle = exportFullDatabaseBackup(operator);
      res.json(bundle);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Device Handoff Backup: Restore verified JSON backup onto this device atomically
  app.post('/api/backup/import', (req, res) => {
    try {
      const parsed = backupImportSchema.parse(req.body);
      const restoredCounts = importFullDatabaseBackup(parsed as unknown as FullBackupBundle);
      res.json({
        ok: true,
        restoredCounts,
        snapshot: getStoreSnapshot(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Start Fresh Store: Clears demo/transactional records while preserving Menu & Chart of Accounts
  app.post('/api/store/reset', (_req, res) => {
    try {
      resetStoreTransactions();
      res.json({
        ok: true,
        snapshot: getStoreSnapshot(),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Analytics Workbook: Multi-sheet Excel (.xlsx) with embedded high-DPI PNG graphs
  app.post('/api/export/excel', async (req, res) => {
    try {
      const parsed = excelExportSchema.parse(req.body ?? {});
      const buffer = await generateDreamRollsExcelBuffer(getStoreSnapshot(), parsed.charts ?? {});
      const dateStamp = new Date().toISOString().slice(0, 10);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="dreamrolls-analytics-${dateStamp}.xlsx"`
      );
      res.send(buffer);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  return app;
}

async function startServer() {
  const app = createApiApp();

  const PORT = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Dream Rolls POS & Ledger server running on http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer();
}
