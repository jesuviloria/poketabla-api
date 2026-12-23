import jwt from 'jsonwebtoken';
import { activeUser, authorizedTournament, requireOwner, scopedStore } from '../domain/permissions.mjs';
import { fail } from '../domain/validation.mjs';

export const sessionCookie = 'poketabla_session';
export const sessionCookieOptions = (req) => ({
  httpOnly: true, sameSite: 'lax', path: '/', secure: req.secure || req.get('x-forwarded-proto') === 'https'
});
export const sessionToken = (req) => req.get('Cookie')?.split(';').map((part) => part.trim())
  .find((part) => part.startsWith(sessionCookie + '='))?.slice(sessionCookie.length + 1);

export function authenticate(db, secret) {
  return async (req, _res, next) => {
    let claims;
    const token = sessionToken(req) ?? req.get('Authorization')?.match(/^Bearer (.+)$/)?.[1];
    try { claims = jwt.verify(token ?? '', secret, { algorithms: ['HS256'] }); }
    catch { throw fail(401, 'Inicia sesión para continuar.'); }
    if (req.is('multipart/form-data')) req.pause();
    req.snapshot = await db.read();
    req.user = activeUser(req.snapshot, claims.sub, claims.version);
    next();
  };
}

export const owner = (req, _res, next) => {
  requireOwner(req.user);
  next();
};

export function requireChangedPassword(req, _res, next) {
  if (req.user.mustChangePassword) throw fail(403, 'Debes cambiar tu contraseña temporal antes de continuar.');
  next();
}

export const storeScope = (req, _res, next) => {
  req.store = scopedStore(req.snapshot, req.user, req.params.id);
  next();
};

export const tournamentScope = (req, _res, next) => {
  authorizedTournament(req.snapshot, req.params.id, req.user);
  next();
};
