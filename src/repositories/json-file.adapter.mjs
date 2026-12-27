import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { defaultScoring } from '../domain/scoring.mjs';

export function openJsonDatabase(path, initialize, restoreOwner) {
  const write = (data) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 });
    renameSync(path + '.tmp', path);
  };
  let current;
  if (existsSync(path)) {
    current = JSON.parse(readFileSync(path, 'utf8'));
    for (const store of current.stores) store.scoringConfig ??= defaultScoring();
    for (const tournament of current.tournaments) {
      tournament.date ??= '';
      for (const player of tournament.players ?? []) player.decklist ??= '';
    }
    if (restoreOwner(current)) write(current);
  } else {
    current = initialize();
    write(current);
  }
  return {
    name: 'JSON file store',
    read() { return current; },
    listAuditLogs() { return (current.auditLogs ?? []).slice(-100).reverse(); },
    update(fn) {
      const draft = structuredClone(current);
      const result = fn(draft);
      write(draft);
      current = draft;
      return result;
    }
  };
}
