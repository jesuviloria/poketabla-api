import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { recordAudit } from '../domain/audit.mjs';
import { clearPasswordReset, resetTokenHash } from '../domain/password-reset.mjs';
import { activeUser } from '../domain/permissions.mjs';
import { userInfo } from '../domain/state-views.mjs';
import { fail, hashPassword } from '../domain/validation.mjs';
import { sessionCookie, sessionCookieOptions } from '../middlewares/auth.middleware.mjs';
import { limit } from '../middlewares/request-limits.mjs';

const sessionSeconds = 8 * 60 * 60;
const fallbackLoginHash = '$2b$12$itMyDILYsy9omaLokzKAzehJLrWk1NszV2eHNtx4Dh8eW03RQ3HKa';
const resetRequestMessage = 'Si el correo está registrado, se envió la solicitud al administrador general.';
const resetEmailMessage = 'Si el correo está registrado, recibirás un enlace para restablecer tu contraseña.';

const resetUser = (data, hash) => data.users.find((user) => user.active &&
  user.passwordResetTokenHash === hash && Date.parse(user.passwordResetExpiresAt) > Date.now());
const invalidReset = () => fail(400, 'El enlace de recuperación no es válido o ya venció.');

export function authRoutes(db, secret, auth, sendPasswordReset) {
  const router = Router();
  const sendSession = (req, res, user) => {
    const token = jwt.sign({ version: user.version }, secret, { algorithm: 'HS256', subject: user.id, expiresIn: sessionSeconds });
    res.cookie(sessionCookie, token, { ...sessionCookieOptions(req), maxAge: sessionSeconds * 1000 })
      .json({ user: userInfo(user) });
  };

  const emailPasswordReset = async (req, eligible) => {
    if (!(await db.read()).users.some(eligible)) return;
    const token = randomBytes(32).toString('hex');
    const digest = resetTokenHash(token);
    const recipient = await db.update((draft) => {
      const user = draft.users.find(eligible);
      if (!user) return;
      user.passwordResetTokenHash = digest;
      user.passwordResetExpiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
      delete user.passwordResetRequestedAt;
      return { id: user.id, email: user.email, name: user.name };
    });
    if (!recipient) return;
    await sendPasswordReset({ email: recipient.email, name: recipient.name, token });
    await db.update((draft) => {
      recordAudit(draft, req, null, 'auth.password_reset_email', 'user', recipient.id);
    });
  };

  router.post('/login', limit(15, true), async (req, res) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string' || Buffer.byteLength(password) > 72) {
      throw fail(400, 'Ingresa un correo y una contraseña válidos.');
    }
    const data = await db.read();
    const user = data.users.find((entry) => entry.email === email.trim().toLowerCase());
    const valid = await bcrypt.compare(password, user?.hash ?? fallbackLoginHash);
    if (!user?.active || !user.hash || !valid) throw fail(401, 'Correo o contraseña incorrectos.');
    await db.update((draft) => {
      const actor = activeUser(draft, user.id, user.version);
      recordAudit(draft, req, actor, 'auth.login', 'user', actor.id);
    });
    sendSession(req, res, user);
  });
  router.get('/me', auth, (req, res) => res.json({ user: userInfo(req.user) }));
  router.post('/change-password', limit(10, true), auth, async (req, res) => {
    const { currentPassword, newPassword } = req.body ?? {};
    if (typeof currentPassword !== 'string' || !currentPassword || Buffer.byteLength(currentPassword) > 72) {
      throw fail(400, 'Escribe tu contraseña actual.');
    }
    if (!(await bcrypt.compare(currentPassword, req.user.hash))) throw fail(400, 'La contraseña actual es incorrecta.');
    if (newPassword === currentPassword) throw fail(400, 'La nueva contraseña debe ser distinta de la actual.');
    const hash = await hashPassword(newPassword);
    const user = await db.update((draft) => {
      const actor = activeUser(draft, req.user.id, req.user.version);
      actor.hash = hash;
      actor.mustChangePassword = false;
      clearPasswordReset(actor);
      actor.version++;
      recordAudit(draft, req, actor, 'auth.password_change', 'user', actor.id);
      return actor;
    });
    sendSession(req, res, user);
  });
  router.post('/forgot-password', limit(5), async (req, res) => {
    const input = req.body?.email;
    const email = typeof input === 'string' ? input.trim().toLowerCase() : '';
    const eligible = (user) => user.active && user.role === 'STORE_ADMIN' && user.email === email;
    if (sendPasswordReset) {
      res.json({ message: resetEmailMessage });
      if (email && email.length <= 254) {
        void emailPasswordReset(req, eligible).catch(() => {
          console.error('No se pudo completar el envío del correo de recuperación.');
        });
      }
      return;
    }
    if (email && email.length <= 254) {
      if ((await db.read()).users.some(eligible)) {
        await db.update((draft) => {
          const user = draft.users.find(eligible);
          if (!user) return;
          user.passwordResetRequestedAt = new Date().toISOString();
          recordAudit(draft, req, null, 'auth.password_reset_request', 'user', user.id);
        });
      }
    }
    res.json({ message: resetRequestMessage });
  });
  router.post('/reset-password', limit(10), async (req, res) => {
    const { token, newPassword } = req.body ?? {};
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) throw invalidReset();
    const digest = resetTokenHash(token);
    const recipient = resetUser(await db.read(), digest);
    if (!recipient) throw invalidReset();
    const currentHash = recipient.hash;
    const hash = await hashPassword(newPassword);
    if (await bcrypt.compare(newPassword, currentHash)) {
      throw fail(400, 'La nueva contraseña debe ser diferente a la contraseña actual.');
    }
    await db.update((draft) => {
      const user = resetUser(draft, digest);
      if (!user || user.hash !== currentHash) throw invalidReset();
      user.hash = hash;
      user.mustChangePassword = false;
      user.version++;
      clearPasswordReset(user);
      recordAudit(draft, req, user, 'auth.password_reset_complete', 'user', user.id);
    });
    res.json({ message: 'Contraseña restablecida.' });
  });
  router.post('/logout', (req, res) => res.clearCookie(sessionCookie, sessionCookieOptions(req)).sendStatus(204));
  return router;
}
