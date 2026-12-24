import express from 'express';
import helmet from 'helmet';
import { runtimeConfig } from './config/runtime.mjs';
import { fail } from './domain/validation.mjs';
import { authenticate, owner } from './middlewares/auth.middleware.mjs';
import { protectCsrf } from './middlewares/csrf.middleware.mjs';
import { handleError } from './middlewares/error.middleware.mjs';
import { openStateRepository } from './repositories/state.repository.mjs';
import { authRoutes } from './routes/auth.routes.mjs';
import { locationsRoutes } from './routes/locations.routes.mjs';
import { publicRoutes } from './routes/public.routes.mjs';
import { storeAdminRoutes, storeToolsRoutes } from './routes/store-admin.routes.mjs';
import { superAdminRoutes } from './routes/super-admin.routes.mjs';
import { createLocationService } from './services/csc.mjs';
import { createMailer } from './services/mailer.mjs';

export async function createApp(options) {
  const config = runtimeConfig(options);
  const { demo, secret, trustProxy } = config;
  const { sendPasswordReset, sendWelcomeEmail } = createMailer(config);
  const db = await openStateRepository(config);
  const app = express();
  app.locals.storageEngine = db.name;
  if (trustProxy > 0) app.set('trust proxy', trustProxy);
  app.use(helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } } }));
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, protectCsrf(config.appUrl));
  app.use(express.json({ limit: '32kb' }));

  const auth = authenticate(db, secret);
  app.use('/api', publicRoutes(db, demo), authRoutes(db, secret, auth, sendPasswordReset));
  app.use('/api/locations', auth, owner, locationsRoutes(createLocationService(config.cscApiKey)));
  app.use('/api/admin', storeAdminRoutes(db, auth));
  app.use('/api/store', storeToolsRoutes(db, auth));
  app.use('/api/superadmin', superAdminRoutes(db, auth, sendWelcomeEmail));

  app.use('/api', (_req, _res) => { throw fail(404, 'No se encontró el recurso.'); });
  app.use(handleError);
  return app;
}
