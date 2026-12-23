import { Router } from 'express';
import { countryCode, stateCode } from '../domain/store-location.mjs';

export function locationsRoutes(locations) {
  const router = Router();
  router.get('/countries', async (_req, res) => res.json(await locations.countries()));
  router.get('/countries/:countryCode/states', async (req, res) =>
    res.json(await locations.states(countryCode(req.params.countryCode))));
  router.get('/countries/:countryCode/states/:stateCode/cities', async (req, res) =>
    res.json(await locations.cities(countryCode(req.params.countryCode), stateCode(req.params.stateCode))));
  return router;
}
