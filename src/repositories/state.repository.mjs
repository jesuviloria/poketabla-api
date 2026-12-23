import { seed } from '../domain/seed.mjs';
import { openJsonDatabase } from './json-file.adapter.mjs';
import { openSupabaseDatabase } from './supabase.adapter.mjs';

export function openStateRepository({ dbPath, supabaseUrl, supabaseKey, demo, ownerEmail, ownerPassword }) {
  const initialize = () => seed(demo, ownerEmail, ownerPassword);
  return supabaseUrl ? openSupabaseDatabase(supabaseUrl, supabaseKey, initialize) : openJsonDatabase(dbPath, initialize);
}
