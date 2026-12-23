import { Router } from 'express';
import { sameCode } from '../domain/access-code.mjs';
import { directoryStore, storeById, viewStore } from '../domain/state-views.mjs';
import { fail } from '../domain/validation.mjs';
import { limit } from '../middlewares/request-limits.mjs';

export function publicRoutes(db, demo) {
  const router = Router();
  router.get('/health', (_req, res) => res.json({ ok: true }));
  router.get('/config', (_req, res) => res.json({ demo }));
  router.get('/stores', async (_req, res) => {
    const data = await db.read();
    res.json(data.stores.filter((store) => store.active).map((store) => directoryStore(data, store)));
  });
  router.get('/stores/:id', async (req, res) => {
    const data = await db.read();
    const store = storeById(data, req.params.id);
    if (!store?.active) throw fail(404, 'No se encontró la tienda.');
    res.json(directoryStore(data, store));
  });
  router.post('/stores/:id/standings', limit(20, true), async (req, res) => {
    const data = await db.read();
    const store = storeById(data, req.params.id);
    if (!store?.active) throw fail(404, 'No se encontró la tienda.');
    if (!sameCode(req.body?.code, store.code)) throw fail(403, 'El código de acceso no es correcto.');
    res.json(viewStore(data, store, false));
  });
  return router;
}
