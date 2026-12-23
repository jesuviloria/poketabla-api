import { fail, required } from './validation.mjs';

function code(value, label, pattern) {
  const normalized = required(value, label, 8).toUpperCase();
  if (!pattern.test(normalized)) throw fail(400, label + ' inválido.');
  return normalized;
}

export const countryCode = (value) => code(value, 'Código del país', /^[A-Z]{2}$/);
export const stateCode = (value) => code(value, 'Código del estado o departamento', /^[A-Z0-9-]{1,8}$/);

export function storeLocationChanges(body) {
  const location = { city: required(body.city, 'Ciudad') };
  for (const [key, label, max] of [
    ['country', 'País', 120], ['state', 'Estado o departamento', 120], ['place', 'Lugar o dirección', 240]
  ]) {
    if (body[key] !== undefined) location[key] = body[key] === '' ? '' : required(body[key], label, max);
  }
  if (body.countryCode !== undefined) location.countryCode = body.countryCode === '' ? '' : countryCode(body.countryCode);
  if (body.stateCode !== undefined) location.stateCode = body.stateCode === '' ? '' : stateCode(body.stateCode);
  return location;
}
