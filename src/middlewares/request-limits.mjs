import { rateLimit } from 'express-rate-limit';

export const limit = (max, skipSuccessfulRequests = false) => rateLimit({
  limit: max, windowMs: 15 * 60_000, standardHeaders: 'draft-8', legacyHeaders: false,
  skipSuccessfulRequests, message: { error: 'Demasiados intentos. Vuelve a intentarlo en unos minutos.' }
});
