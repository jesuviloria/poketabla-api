import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createApp } from '../src/app.mjs';
import { openStateRepository } from '../src/repositories/state.repository.mjs';

const key = 'local-test-key';
const email = 'supabase-test@example.com';
const password = 'Local test password';

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  return 'http://127.0.0.1:' + server.address().port;
}

async function mockPostgrest(t, { concurrentWrites = false } = {}) {
  let revision;
  const mock = { inserts: 0, writes: 0, conflicts: 0, tables: {}, auditLogs: [] };
  const firstTwoWrites = Promise.withResolvers();
  mock.url = await listen(t, createServer(async (req, res) => {
    const send = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const url = new URL(req.url, 'http://localhost');
    if (req.headers.apikey !== key) return send(403, {});
    if (mock.missing) return send(404, { code: 'PGRST202', message: 'provider details' });
    if (req.method === 'HEAD' && ['/rest/v1/audit_logs', '/rest/v1/users', '/rest/v1/stores', '/rest/v1/tournaments', '/rest/v1/standings'].includes(url.pathname)) {
      if (url.pathname === '/rest/v1/tournaments') assert.equal(url.searchParams.get('select'), 'season,archived,tournament_date');
      if (url.pathname === '/rest/v1/stores') assert.equal(url.searchParams.get('select'), 'scoring_config');
      if (url.pathname === '/rest/v1/standings') assert.equal(url.searchParams.get('select'), 'decklist,source_rank');
      return send(200, null);
    }
    if (req.method === 'GET' && url.pathname === '/rest/v1/audit_logs') {
      assert.equal(url.searchParams.get('limit'), '100');
      assert.equal(url.searchParams.get('order'), 'created_at.desc,id.desc');
      return send(200, mock.auditLogs.toReversed());
    }
    if (req.method === 'GET' && url.pathname === '/rest/v1/rpc/poketabla_read_state') {
      if (!revision) return send(200, null);
      const { standings, tournaments, ...state } = mock.tables;
      return send(200, { revision, state: {
        ...state,
        tournaments: tournaments.map((tournament) => ({ ...tournament, players: standings
          .filter((row) => row.tournamentId === tournament.id).map(({ tournamentId, ...player }) => player) }))
      } });
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    if (req.method === 'POST' && url.pathname === '/rest/v1/rpc/poketabla_write_state') {
      const { p_expected_revision: expected, p_next_revision: next, p_state: state } = body;
      if (expected !== null) mock.writes++;
      if (concurrentWrites && expected !== null) {
        if (mock.writes === 2) firstTwoWrites.resolve();
        await firstTwoWrites.promise;
      }
      if (expected !== (revision ?? null)) {
        if (expected !== null) mock.conflicts++;
        return send(200, false);
      }
      if (mock.rejectWrite) return send(400, { code: '23503', message: 'private provider details' });
      if (!revision) mock.inserts++;
      revision = next;
      mock.auditLogs.push(...(state.auditLogs ?? []));
      mock.tables = {
        stores: state.stores,
        users: state.users,
        tournaments: state.tournaments.map(({ players, ...tournament }) => tournament),
        standings: state.tournaments.flatMap(({ id, players }) => players.map((player) => ({ ...player, tournamentId: id }))),
        uploads: state.uploads
      };
      return send(200, true);
    }
    return send(400, {});
  }));
  return mock;
}

function request(base, path, method = 'GET', body, token) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  return fetch(base + '/api' + path, { method, headers, body });
}

test('Supabase inicializa una sola vez y otros servidores leen los cambios sin reiniciar', async (t) => {
  const mock = await mockPostgrest(t);
  const options = { supabaseUrl: mock.url, supabaseKey: key, demo: true };
  const first = await createApp(options);
  const second = await createApp({ ...options, ownerEmail: '', ownerPassword: '' });
  assert.equal(first.locals.storageEngine, 'Supabase');
  const writer = await listen(t, createServer(first));
  const reader = await listen(t, createServer(second));
  assert.equal((await (await request(reader, '/stores')).json()).length, 3);
  const login = await request(writer, '/login', 'POST', {
    email: 'admin@pokecenter.com', password: 'Tienda123!'
  });
  assert.equal(login.status, 200);
  const token = login.headers.get('set-cookie')?.match(/^poketabla_session=([^;]+)/)?.[1];
  assert.ok(token);
  const config = { mode: 'placement', tiers: [{ from: 1, to: 1, points: 5 }], participationPoints: 1 };
  assert.equal((await request(writer, '/store/scoring', 'PUT', config, token)).status, 200);
  const file = new FormData();
  file.set('mode', 'replace');
  file.set('date', '2026-11-07');
  file.set('file', new Blob(['Clasificación,Jugador,Puntos,POP ID,Decklist\n1,Jugadora de prueba,42,000123,4 Pikachu\n']), 'resultados.csv');
  const upload = await request(writer, '/admin/tournaments/pokecenter-1/import', 'POST', file, token);
  assert.equal(upload.status, 201);
  const entry = await upload.json();
  assert.deepEqual(mock.tables.uploads, [entry]);
  assert.equal(mock.tables.users.find(({ email }) => email === 'admin@pokecenter.com').storeId, 'pokecenter');
  assert.equal(mock.tables.tournaments.find(({ id }) => id === 'pokecenter-1').storeId, 'pokecenter');
  assert.deepEqual(mock.tables.standings.filter(({ tournamentId }) => tournamentId === 'pokecenter-1').map(({ popId, points }) => ({
    popId, points
  })), [{ popId: '000123', points: 5 }]);
  assert.equal(mock.tables.standings.find(({ popId }) => popId === '000123').rank, 1);
  const archive = await request(writer, '/store/tournaments/pokecenter-1/archive', 'PATCH', { season: 'Copa de verano', archived: true }, token);
  assert.equal(archive.status, 200);
  const stored = mock.tables.tournaments.find(({ id }) => id === 'pokecenter-1');
  assert.equal(stored.season, 'Copa de verano');
  assert.equal(stored.date, '2026-11-07');
  assert.equal(stored.archived, true);
  const result = await request(writer, '/admin/stores/pokecenter/code', 'POST', undefined, token);
  assert.equal(result.status, 200);
  const { code } = await result.json();
  const view = await request(reader, '/stores/pokecenter/standings', 'POST', { code });
  assert.equal(view.status, 200);
  const publicView = await view.json();
  const [tournament] = publicView.tournaments;
  assert.deepEqual(publicView.store.scoringConfig, config);
  assert.equal(tournament.players[0].points, 5);
  assert.equal(Object.hasOwn(tournament.players[0], 'decklist'), false);
  const readerLogin = await request(reader, '/login', 'POST', {
    email: 'admin@pokecenter.com', password: 'Tienda123!'
  });
  assert.equal(readerLogin.status, 200);
  const readerToken = readerLogin.headers.get('set-cookie')?.match(/^poketabla_session=([^;]+)/)?.[1];
  const results = await request(reader, '/admin/tournaments/pokecenter-1/results', 'GET', undefined, readerToken);
  assert.equal(results.status, 200);
  assert.equal((await results.json())[0].decklist, '4 Pikachu');
  assert.equal(tournament.season, 'Copa de verano');
  assert.equal(tournament.date, '2026-11-07');
  assert.equal(tournament.archived, true);
  assert.equal((await request(reader, '/stores/pokecenter/standings', 'POST', { code: 'PIKA2026' })).status, 403);
  const owner = await request(reader, '/login', 'POST', { email: 'superadmin@poketabla.com', password: 'Admin123!' });
  assert.equal(owner.status, 200);
  const ownerToken = owner.headers.get('set-cookie')?.match(/^poketabla_session=([^;]+)/)?.[1];
  const audit = await request(reader, '/superadmin/audit-logs', 'GET', undefined, ownerToken);
  assert.equal(audit.status, 200);
  assert.deepEqual((await audit.json()).map(({ action }) => action),
    ['auth.login', 'auth.login', 'tournament.archive', 'standings.upload', 'store.scoring.update', 'auth.login']);
  assert.equal(mock.inserts, 1);
});

test('El inicio de sesión sin usuarios devuelve 401 aunque no se hayan configurado las credenciales del propietario', async (t) => {
  const mock = await mockPostgrest(t);
  const options = { supabaseUrl: mock.url, supabaseKey: key, demo: true };
  await createApp(options);
  mock.tables.users = [];
  const base = await listen(t, createServer(await createApp({ ...options, ownerEmail: '', ownerPassword: '' })));
  const login = await request(base, '/login', 'POST', { email, password });
  assert.equal(login.status, 401);
  assert.equal(login.headers.get('set-cookie'), null);
  assert.deepEqual(mock.tables.users, []);
});

test('Supabase restaura un solo superadministrador sin modificar las tiendas ni sus resultados', async (t) => {
  const mock = await mockPostgrest(t, { concurrentWrites: true });
  const options = { supabaseUrl: mock.url, supabaseKey: key, demo: true };
  await createApp(options);
  const previousOwner = mock.tables.users.find(({ role }) => role === 'SUPER_ADMIN');
  mock.tables.users = mock.tables.users.filter(({ role }) => role !== 'SUPER_ADMIN');
  const { users: previousUsers, ...previousData } = structuredClone(mock.tables);
  const recovery = { ...options, demo: false, secret: 'local test secret for the recovery app', ownerEmail: email, ownerPassword: password };
  await assert.rejects(openStateRepository({ ...recovery, ownerEmail: previousUsers[0].email }), /OWNER_EMAIL ya está registrado/);
  const [app] = await Promise.all([createApp(recovery), createApp(recovery)]);
  const { users, ...recoveredData } = mock.tables;
  const [owner] = users.filter(({ role }) => role === 'SUPER_ADMIN');
  assert.notEqual(owner.id, previousOwner.id);
  assert.deepEqual(users, [...previousUsers, owner]);
  assert.deepEqual(recoveredData, previousData);
  assert.equal(mock.conflicts, 1);
  const base = await listen(t, createServer(app));
  const login = await request(base, '/login', 'POST', { email, password });
  assert.equal(login.status, 200);
  assert.equal((await login.json()).user.role, 'SUPER_ADMIN');
  const token = login.headers.get('set-cookie')?.match(/^poketabla_session=([^;]+)/)?.[1];
  assert.ok(token);
  const newPassword = 'Updated local test password';
  const change = await request(base, '/change-password', 'POST', { currentPassword: password, newPassword }, token);
  assert.equal(change.status, 200);
  const restarted = await listen(t, createServer(await createApp(recovery)));
  assert.equal((await request(restarted, '/login', 'POST', { email, password })).status, 401);
  assert.equal((await request(restarted, '/login', 'POST', { email, password: newPassword })).status, 200);
});

test('Supabase reintenta conflictos sin perder cambios y no publica una mutación que falla', async (t) => {
  const mock = await mockPostgrest(t, { concurrentWrites: true });
  const options = { supabaseUrl: mock.url, supabaseKey: key, demo: false, ownerEmail: email, ownerPassword: password };
  const [first, second] = await Promise.all([1, 2].map(() => openStateRepository(options)));
  assert.equal(mock.inserts, 1);
  const results = await Promise.all([first, second].map((db, i) => db.update((draft) => {
    draft.stores.push({ id: 'store-' + i });
    return draft.stores.length;
  })));
  assert.deepEqual(results.sort(), [1, 2]);
  assert.equal(mock.conflicts, 1);
  await assert.rejects(first.update((draft) => {
    draft.stores.length = 0;
    throw new Error('Cancelado');
  }), /Cancelado/);
  assert.equal(mock.writes, 3);
  assert.deepEqual((await second.read()).stores.map(({ id }) => id).sort(), ['store-0', 'store-1']);
  mock.rejectWrite = true;
  await assert.rejects(first.update((draft) => { draft.stores.length = 0; }), {
    message: 'No se pudo acceder al almacén de Supabase. Revisa la configuración del servidor y los permisos de la tabla.'
  });
  assert.equal((await second.read()).stores.length, 2);
});

test('Una configuración incompleta o sin el esquema de Supabase detiene el arranque', async (t) => {
  const mock = await mockPostgrest(t);
  mock.missing = true;
  await assert.rejects(createApp({ demo: true, supabaseUrl: mock.url, supabaseKey: '' }), /Configura SUPABASE_URL/);
  await assert.rejects(createApp({ demo: true, supabaseUrl: mock.url, supabaseKey: key }), {
    message: 'No se encontró el esquema relacional de PokeTabla en Supabase. Ejecuta supabase/schema.sql en el SQL Editor.'
  });
  assert.equal(mock.inserts, 0);
});

test('Supabase conserva el estado temporal y permite usar el enlace de recuperación desde otra instancia', async (t) => {
  const mock = await mockPostgrest(t);
  const options = { supabaseUrl: mock.url, supabaseKey: key, demo: true, resendApiKey: '' };
  const first = await listen(t, createServer(await createApp(options)));
  const second = await listen(t, createServer(await createApp(options)));
  const owner = await request(first, '/login', 'POST', { email: 'superadmin@poketabla.com', password: 'Admin123!' });
  assert.equal(owner.status, 200);
  const ownerToken = owner.headers.get('set-cookie')?.match(/^poketabla_session=([^;]+)/)?.[1];
  const account = { email, name: 'Recuperación de prueba', password, storeId: 'pokecenter' };
  const created = await request(first, '/superadmin/users', 'POST', account, ownerToken);
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const stored = () => mock.tables.users.find((user) => user.id === id);
  assert.equal(stored().mustChangePassword, true);
  assert.equal((await request(second, '/forgot-password', 'POST', { email })).status, 200);
  assert.ok(stored().passwordResetRequestedAt);
  const link = await request(first, '/superadmin/users/' + id + '/reset-link', 'POST', undefined, ownerToken);
  assert.equal(link.status, 200);
  const { resetPath } = await link.json();
  const token = new URL(resetPath, first).searchParams.get('token');
  assert.match(stored().passwordResetTokenHash, /^[a-f0-9]{64}$/);
  assert.notEqual(stored().passwordResetTokenHash, token);
  assert.equal(stored().passwordResetRequestedAt, undefined);
  assert.equal((await request(second, '/reset-password', 'POST', { token, newPassword: 'Password restored' })).status, 200);
  assert.equal(stored().mustChangePassword, false);
  assert.equal(stored().passwordResetTokenHash, undefined);
  assert.equal(stored().passwordResetExpiresAt, undefined);
  assert.equal(stored().version, 1);
});
