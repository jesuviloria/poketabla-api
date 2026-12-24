export function normalizeDecklist(value) {
  if (typeof value !== 'string' || value.trim().length > 10_000 || value.includes('\0')) {
    throw new Error('La lista de mazo debe ser texto de hasta 10.000 caracteres.');
  }
  return value.trim();
}
