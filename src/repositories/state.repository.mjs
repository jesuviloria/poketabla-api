import { randomUUID } from 'node:crypto';
import { seed, seedOwner } from '../domain/seed.mjs';
import { openJsonDatabase } from './json-file.adapter.mjs';
import { openSupabaseDatabase } from './supabase.adapter.mjs';

export function openStateRepository({ dbPath, supabaseUrl, supabaseKey, demo, ownerEmail, ownerPassword }) {
  const initialize = () => seed(demo, ownerEmail, ownerPassword);
  let owner;
  const restoreOwner = (state) => {
    const normalizedEmail = ownerEmail?.trim().toLowerCase();
    if (!normalizedEmail || !ownerPassword || state.users.some(({ role }) => role === 'SUPER_ADMIN')) return false;
    if (state.users.some(({ email }) => email === normalizedEmail)) {
      throw new Error('OWNER_EMAIL ya está registrado en otra cuenta. Configura un correo distinto.');
    }
    owner ??= seedOwner(normalizedEmail, ownerPassword, randomUUID());
    state.users.push(owner);
    return true;
  };
  return supabaseUrl ? openSupabaseDatabase(supabaseUrl, supabaseKey, initialize, restoreOwner) :
    openJsonDatabase(dbPath, initialize, restoreOwner);
}
