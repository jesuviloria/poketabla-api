import { randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { newCode } from '../domain/access-code.mjs';
import { recordAudit } from '../domain/audit.mjs';
import { clearPasswordReset, resetTokenHash } from '../domain/password-reset.mjs';
import { activeUser, requireOwner } from '../domain/permissions.mjs';
import { userInfo, viewStore } from '../domain/state-views.mjs';
import { storeLocationChanges } from '../domain/store-location.mjs';
import { fail, hashPassword, required } from '../domain/validation.mjs';
import { owner, requireChangedPassword, storeScope } from '../middlewares/auth.middleware.mjs';
import { ResendError } from '../services/mailer.mjs';

async function welcomeEmailStatus(sendWelcomeEmail, storeActive, account) {
  if (!storeActive) return { sent: false, reason: 'La tienda está inactiva.' };
  if (!sendWelcomeEmail) return { sent: false, reason: 'El envío de correo no está configurado.' };
  try {
    await sendWelcomeEmail(account);
    return { sent: true };
  } catch (error) {
    console.error('No se pudo enviar el correo de bienvenida.');
    const reason = error instanceof ResendError
      ? error.status === 403
        ? 'Resend rechazó el remitente o la clave (HTTP 403). Revisa los permisos del dominio en Resend.'
        : 'Resend no aceptó el correo (HTTP ' + error.status + ').'
      : 'No se pudo completar el envío a Resend.';
    return { sent: false, reason };
  }
}

export function superAdminRoutes(db, auth, sendWelcomeEmail) {
  const router = Router();
  const updateAsOwner = (req, fn) => db.update((draft) => {
    requireOwner(activeUser(draft, req.user.id, req.user.version));
    return fn(draft);
  });

  router.use(auth, requireChangedPassword, owner);
  router.get('/audit-logs', async (_req, res) => res.json(await db.listAuditLogs()));
  router.get('/dashboard', (req, res) => {
    const { stores, tournaments, users, uploads } = req.snapshot;
    const activeStoreIds = new Set(stores.filter((store) => store.active).map((store) => store.id));
    const players = new Set(tournaments.flatMap((t) => t.players.map((p) => p.popId ? 'id:' + p.popId : 'name:' + p.name.toLowerCase())));
    res.json({ stores, users: users.filter((u) => u.role === 'STORE_ADMIN').map(userInfo), stats: {
      stores: stores.length, tournaments: tournaments.filter((t) => t.active && activeStoreIds.has(t.storeId)).length,
      players: players.size, uploads: uploads.length
    } });
  });
  const saveStore = (getId) => async (req, res) => {
    const id = getId(req);
    const body = req.body ?? {};
    const { active } = body;
    const name = required(body.name, 'Nombre de la tienda');
    const location = storeLocationChanges(body);
    if (typeof active !== 'boolean') throw fail(400, 'Selecciona el estado de la tienda.');
    const store = await updateAsOwner(req, (draft) => {
      const item = id ? draft.stores.find((s) => s.id === id) : { id: randomUUID(), code: newCode(name) };
      if (!item) throw fail(404, 'No se encontró la tienda.');
      const updated = { ...item, ...location };
      if (Boolean(updated.country) !== Boolean(updated.countryCode) ||
          Boolean(updated.state) !== Boolean(updated.stateCode) || (updated.stateCode && !updated.countryCode)) {
        throw fail(400, 'Selecciona un país y un estado o departamento válidos.');
      }
      Object.assign(item, { name, active });
      for (const [key, value] of Object.entries(location)) {
        if (value) item[key] = value;
        else delete item[key];
      }
      if (!id) draft.stores.push(item);
      recordAudit(draft, req, req.user, id ? 'store.update' : 'store.create', 'store', item.id, { active });
      return item;
    });
    res.status(id ? 200 : 201).json(store);
  };
  router.post('/stores', saveStore(() => undefined));
  router.put('/stores/:id', saveStore((req) => req.params.id));
  router.put('/stores', saveStore((req) => req.body?.id));
  router.get('/stores/:id/standings', storeScope, (req, res) => res.json(viewStore(req.snapshot, req.store, true)));
  router.post('/users', async (req, res) => {
    const email = required(req.body?.email, 'Correo electrónico', 254).toLowerCase();
    const name = required(req.body?.name, 'Nombre');
    const { storeId, password } = req.body ?? {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail(400, 'Ingresa un correo válido.');
    const hash = await hashPassword(password);
    const { user, storeName, storeActive } = await updateAsOwner(req, (draft) => {
      const store = draft.stores.find((s) => s.id === storeId);
      if (!store) throw fail(400, 'Selecciona una tienda válida.');
      if (draft.users.some((entry) => entry.email === email)) throw fail(409, 'Ese correo ya está registrado.');
      const item = { id: randomUUID(), name, email, hash, storeId, role: 'STORE_ADMIN', active: true, version: 0, mustChangePassword: true };
      draft.users.push(item);
      recordAudit(draft, req, req.user, 'user.create', 'user', item.id, { storeId });
      return { user: userInfo(item), storeName: store.name, storeActive: store.active };
    });
    const welcomeEmail = await welcomeEmailStatus(sendWelcomeEmail, storeActive, { email, name, storeName, temporaryPassword: password });
    res.status(201).json({ ...user, welcomeEmail });
  });
  router.patch('/users/:id', async (req, res) => {
    const { active, password } = req.body ?? {};
    if (typeof active !== 'boolean' && password === undefined) throw fail(400, 'No se indicó ningún cambio.');
    const hash = password === undefined ? undefined : await hashPassword(password);
    const result = await updateAsOwner(req, (draft) => {
      const user = draft.users.find((entry) => entry.id === req.params.id && entry.role === 'STORE_ADMIN');
      if (!user) throw fail(404, 'No se encontró el administrador de tienda.');
      if (typeof active === 'boolean') user.active = active;
      if (hash) {
        user.hash = hash;
        user.mustChangePassword = true;
      }
      if (hash || active === false) clearPasswordReset(user);
      user.version++;
      recordAudit(draft, req, req.user, 'user.update', 'user', user.id, { active: user.active, passwordChanged: Boolean(hash) });
      return userInfo(user);
    });
    res.json(result);
  });
  router.post('/users/:id/reset-link', async (req, res) => {
    const token = randomBytes(32).toString('hex');
    const hash = resetTokenHash(token);
    const expiresAt = await updateAsOwner(req, (draft) => {
      const user = draft.users.find((entry) => entry.id === req.params.id && entry.role === 'STORE_ADMIN' && entry.active);
      if (!user) throw fail(404, 'No se encontró un administrador de tienda activo.');
      const expiry = new Date(Date.now() + 30 * 60_000).toISOString();
      user.passwordResetTokenHash = hash;
      user.passwordResetExpiresAt = expiry;
      delete user.passwordResetRequestedAt;
      recordAudit(draft, req, req.user, 'auth.password_reset_link', 'user', user.id);
      return expiry;
    });
    res.json({ resetPath: '/restablecer-contrasena?token=' + token, expiresAt });
  });
  router.delete('/users/:id', async (req, res) => {
    await updateAsOwner(req, (draft) => {
      const index = draft.users.findIndex((entry) => entry.id === req.params.id && entry.role === 'STORE_ADMIN');
      if (index === -1) throw fail(404, 'No se encontró el administrador de tienda.');
      draft.users.splice(index, 1);
      recordAudit(draft, req, req.user, 'user.delete', 'user', req.params.id);
    });
    res.sendStatus(204);
  });
  return router;
}
