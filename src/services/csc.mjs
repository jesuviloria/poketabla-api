import { City, Country, State } from 'country-state-city';

const endpoint = 'https://api.countrystatecity.in/v1';
const ttl = 24 * 60 * 60 * 1000;

export function createLocationService(apiKey, fetcher = fetch) {
  const cache = new Map();

  async function load(path, local, withCode = true) {
    const cached = cache.get(path);
    if (cached && cached.expires > Date.now()) return cached.result;
    const result = (async () => {
      let rows;
      if (apiKey) {
        try {
          const response = await fetcher(endpoint + path, {
            headers: { 'X-CSCAPI-KEY': apiKey }, redirect: 'error', signal: AbortSignal.timeout(5000)
          });
          if (response.status === 404 && path !== '/countries') return [];
          if (!response.ok) throw new Error();
          rows = await response.json();
          if (!Array.isArray(rows) || !rows.every((row) =>
            typeof row?.name === 'string' && (!withCode || typeof row.iso2 === 'string'))) throw new Error();
        } catch {
          throw Object.assign(new Error('No se pudo consultar Country State City.'), { status: 503 });
        }
      } else {
        rows = local();
      }
      return [...new Map(rows.map((row) => {
        const entry = withCode ? { name: row.name, code: row.iso2 ?? row.isoCode } : { name: row.name };
        return [withCode ? entry.code : entry.name, entry];
      })).values()].sort((a, b) => a.name.localeCompare(b.name, 'es'));
    })();
    if (cache.size >= 512) cache.delete(cache.keys().next().value);
    const entry = { result, expires: Date.now() + ttl };
    cache.set(path, entry);
    try { return await result; }
    catch (error) {
      if (cache.get(path) === entry) cache.delete(path);
      throw error;
    }
  }

  return {
    countries: () => load('/countries', () => Country.getAllCountries()),
    states: (country) => load('/countries/' + country + '/states', () => State.getStatesOfCountry(country)),
    cities: (country, state) => load('/countries/' + country + '/states/' + state + '/cities',
      () => City.getCitiesOfState(country, state), false)
  };
}
