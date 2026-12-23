import { fail } from '../domain/validation.mjs';
import { sessionToken } from './auth.middleware.mjs';

const mutatingMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function webUrl(value) {
  const url = URL.parse(value);
  return url && ['http:', 'https:'].includes(url.protocol) ? url : undefined;
}

export function protectCsrf(appUrl) {
  const appOrigin = webUrl(appUrl)?.origin;
  return (req, _res, next) => {
    if (mutatingMethods.has(req.method)) {
      const source = req.get('Origin') ?? req.get('Referer');
      const host = req.get('X-Forwarded-Host')?.split(',')[0].trim() || req.get('Host');
      const from = source === undefined ? undefined : webUrl(source);
      const hasSession = sessionToken(req) !== undefined;
      if ((source !== undefined && (!from || (from.host !== host?.toLowerCase() && from.origin !== appOrigin))) ||
          (hasSession && (!source || ['same-site', 'cross-site'].includes(req.get('Sec-Fetch-Site'))))) {
        throw fail(403, 'Solicitud bloqueada por protección CSRF.');
      }
    }
    next();
  };
}
