import bcrypt from 'bcryptjs';

export const fail = (status, message) => Object.assign(new Error(message), { status });
export const required = (value, label, max = 120) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw fail(400, label + ': escribe entre 1 y ' + max + ' caracteres.');
  }
  return value.trim();
};

export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72) {
    throw fail(400, 'La contraseña debe tener al menos 8 caracteres y como máximo 72 bytes.');
  }
  return bcrypt.hash(password, 12);
}
