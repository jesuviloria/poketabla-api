import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

function storageError(error) {
  if (['PGRST202', 'PGRST205', '42883', '42P01', '42703'].includes(error?.code)) {
    return new Error('No se encontró el esquema relacional de PokeTabla en Supabase. Ejecuta supabase/schema.sql en el SQL Editor.');
  }
  return new Error('No se pudo acceder al almacén de Supabase. Revisa la configuración del servidor y los permisos de la tabla.');
}

export async function openSupabaseDatabase(url, key, initialize, restoreOwner) {
  let client;
  try {
    client = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } });
  } catch {
    throw new Error('Configura una URL válida de Supabase y su clave de servidor.');
  }
  const load = async () => {
    const { data, error } = await client.rpc('poketabla_read_state', {}, { get: true });
    if (error) throw storageError(error);
    return data;
  };
  const write = async (state, revision) => {
    const { data, error } = await client.rpc('poketabla_write_state', {
      p_expected_revision: revision, p_next_revision: randomUUID(), p_state: state
    });
    if (error) throw storageError(error);
    return data;
  };
  const { error: auditError } = await client.from('audit_logs').select('id', { head: true }).limit(1);
  if (auditError) throw storageError(auditError);
  const { error: usersError } = await client.from('users')
    .select('must_change_password,password_reset_token_hash,password_reset_expires_at,password_reset_requested_at', { head: true }).limit(1);
  if (usersError) throw storageError(usersError);
  const { error: tournamentsError } = await client.from('tournaments').select('season,archived,tournament_date', { head: true }).limit(1);
  if (tournamentsError) throw storageError(tournamentsError);
  const { error: storesError } = await client.from('stores').select('scoring_config', { head: true }).limit(1);
  if (storesError) throw storageError(storesError);
  const { error: standingsError } = await client.from('standings').select('decklist,source_rank', { head: true }).limit(1);
  if (standingsError) throw storageError(standingsError);
  const concurrentWriteError = () => Object.assign(
    new Error('No se pudo guardar el cambio por actividad simultánea. Inténtalo de nuevo.'), { status: 503 });
  for (let attempt = 0; ; attempt++) {
    const row = await load();
    if (row && !restoreOwner(row.state)) break;
    if (attempt === 8) throw concurrentWriteError();
    if (await write(row ? row.state : initialize(), row?.revision ?? null)) break;
  }
  const read = async () => {
    const row = await load();
    if (!row) throw storageError();
    return row;
  };
  return {
    name: 'Supabase',
    async read() { return (await read()).state; },
    async listAuditLogs() {
      const { data, error } = await client.from('audit_logs')
        .select('id,createdAt:created_at,actorUserId:actor_user_id,actorEmail:actor_email,action,targetType:target_type,targetId:target_id,ip,details')
        .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(100);
      if (error) throw storageError(error);
      return data;
    },
    async update(fn) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const { state, revision } = await read();
        const result = fn(state);
        if (await write(state, revision)) return result;
      }
      throw concurrentWriteError();
    }
  };
}
