import { fail } from './validation.mjs';
import { storeById } from './state-views.mjs';

export const activeUser = (data, id, version) => {
  const user = data.users.find((entry) => entry.id === id);
  if (!user?.active || user.version !== version) throw fail(401, 'Tu sesión ya no está activa.');
  if (user.role === 'STORE_ADMIN' && !data.stores.some((store) => store.id === user.storeId && store.active)) {
    throw fail(403, 'La tienda no está activa.');
  }
  return user;
};

export const requireOwner = (user) => {
  if (user.role !== 'SUPER_ADMIN') throw fail(403, 'No tienes permiso para esta acción.');
};

export const scopedStore = (data, user, id) => {
  if (user.role !== 'SUPER_ADMIN' && user.storeId !== id) {
    throw fail(403, 'No tienes permiso para administrar esta tienda.');
  }
  const store = storeById(data, id);
  if (!store) throw fail(404, 'No se encontró la tienda.');
  return store;
};

export const authorizedTournament = (data, id, user) => {
  const t = data.tournaments.find((entry) => entry.id === id);
  if (!t) throw fail(404, 'No se encontró el torneo.');
  if (user.role !== 'SUPER_ADMIN' && user.storeId !== t.storeId) {
    throw fail(403, 'No tienes permiso para administrar este torneo.');
  }
  return t;
};
