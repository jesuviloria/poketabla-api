import { randomInt, timingSafeEqual } from 'node:crypto';

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const storePrefix = (storeName = '') => {
  const words = String(storeName)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length >= 2) return words.map((w) => w[0]).join('').slice(0, 4);
  if (words.length === 1) return words[0].slice(0, 3);
  return 'PKT';
};

export const newCode = (storeName = '') => {
  let suffix = '';
  for (let i = 0; i < 6; i++) suffix += alphabet[randomInt(alphabet.length)];
  return `${storePrefix(storeName)}-${suffix}`;
};
export const sameCode = (input, code) => {
  const a = Buffer.from(typeof input === 'string' ? input.trim().toUpperCase() : '');
  const b = Buffer.from(code);
  return a.length === b.length && timingSafeEqual(a, b);
};
