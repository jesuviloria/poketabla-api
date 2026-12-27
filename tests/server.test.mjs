import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import sharp from 'sharp';
import XLSX from 'xlsx';
import { createApp } from '../src/app.mjs';
import { mergePlayers, readPlayers, resultId } from '../src/domain/spreadsheet.mjs';
import { openStateRepository } from '../src/repositories/state.repository.mjs';
import { createLocationService } from '../src/services/csc.mjs';

let dir, server, base, dbPath;
const appUrl = 'https://poketabla.example.test';
const options = { demo: true, supabaseUrl: '', supabaseKey: '', cscApiKey: '', resendApiKey: '', appUrl };
const storeId = 'pokecenter';
const tourId = storeId + '-1';
const storeUrl = '/stores/' + storeId + '/standings';
const importUrl = '/admin/tournaments/' + tourId + '/import';
const templateUrl = '/admin/tournaments/' + tourId + '/template';
let storeToken, ownerToken;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'poketabla-test-'));
  dbPath = join(dir, 'test.json');
  server = (await createApp({ ...options, dbPath })).listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (dir) await rm(dir, { recursive: true, force: true });
});

function request(path, method = 'GET', body, token) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  return fetch(base + '/api' + path, { method, headers, body });
}

test('El almacén JSON conserva sus datos al restaurar el superadministrador', async () => {
  const path = join(dir, 'owner-recovery.json');
  const state = { users: [], stores: [{ id: 'store' }], tournaments: [{ id: 'tournament', storeId: 'store' }], uploads: [] };
  await writeFile(path, JSON.stringify(state));
  const config = { dbPath: path, ownerEmail: 'owner@example.test', ownerPassword: 'Local test password' };
  const { users, ...data } = openStateRepository(config).read();
  assert.deepEqual(data, { stores: [{ id: 'store', scoringConfig: { mode: 'standard', tiers: [], participationPoints: 0 } }],
    tournaments: [{ ...state.tournaments[0], date: '' }], uploads: state.uploads });
  assert.equal(users.length, 1);
  assert.equal(users[0].role, 'SUPER_ADMIN');
  assert.deepEqual(openStateRepository(config).read().users, users);
});

test('País, departamento y ciudad se pueden consultar sin clave de Country State City', async () => {
  const token = await login('superadmin@poketabla.com', 'Admin123!', 'SUPER_ADMIN');
  const lookup = (path) => request(path, 'GET', undefined, token);
  const locations = '/locations/countries';
  const countries = await lookup(locations);
  assert.equal(countries.status, 200);
  assert.ok((await countries.json()).some(({ code, name }) => code === 'CO' && name === 'Colombia'));
  const states = await lookup(locations + '/co/states');
  assert.equal(states.status, 200);
  assert.ok((await states.json()).some(({ code, name }) => code === 'ANT' && name === 'Antioquia'));
  const cities = await lookup(locations + '/CO/states/ANT/cities');
  assert.equal(cities.status, 200);
  assert.ok((await cities.json()).some(({ name }) => name === 'Medellín'));
  const empty = await lookup(locations + '/CO/states/ZZZ/cities');
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), []);
  assert.equal((await lookup(locations + '/COL/states')).status, 400);
  assert.equal((await lookup(locations + '/CO/states/%2f/cities')).status, 400);
});

test('Solo el superadministrador puede consultar el catálogo de ubicaciones', async () => {
  const token = await login('admin@pokecenter.com', 'Tienda123!', 'STORE_ADMIN');
  for (const path of ['/countries', '/countries/CO/states', '/countries/CO/states/ANT/cities']) {
    assert.equal((await request('/locations' + path)).status, 401);
    assert.equal((await request('/locations' + path, 'GET', undefined, token)).status, 403);
  }
});

test('Country State City usa la clave solo en el servidor, comparte solicitudes y permite reintentar', async () => {
  let calls = 0;
  const service = createLocationService('test-key', async (url, options) => {
    calls++;
    assert.equal(url, 'https://api.countrystatecity.in/v1/countries/CO/states');
    assert.equal(options.headers['X-CSCAPI-KEY'], 'test-key');
    assert.equal(options.redirect, 'error');
    return Response.json([{ id: 1, name: 'Antioquia', iso2: 'ANT' }], { status: calls === 1 ? 503 : 200 });
  });
  await assert.rejects(service.states('CO'), { status: 503 });
  const expected = [{ name: 'Antioquia', code: 'ANT' }];
  assert.deepEqual(await Promise.all([service.states('CO'), service.states('CO')]), [expected, expected]);
  assert.deepEqual(await service.states('CO'), expected);
  assert.equal(calls, 2);
});

test('Country State City interpreta 404 de estados y ciudades como listas vacías', async () => {
  const calls = [];
  const service = createLocationService('test-key', async (url) => {
    calls.push(new URL(url).pathname);
    return new Response(null, { status: 404 });
  });
  assert.deepEqual(await service.states('SG'), []);
  assert.deepEqual(await service.cities('CO', 'ANT'), []);
  assert.deepEqual(await service.states('SG'), []);
  await assert.rejects(service.countries(), { status: 503 });
  assert.deepEqual(calls, ['/v1/countries/SG/states', '/v1/countries/CO/states/ANT/cities', '/v1/countries']);
});

test('Se puede crear una tienda de un país sin departamento con una ciudad escrita a mano', async () => {
  const token = await login('superadmin@poketabla.com', 'Admin123!', 'SUPER_ADMIN');
  const input = { name: 'Tienda sin departamento', country: 'Singapore', countryCode: 'SG', city: 'Singapore', active: false };
  const created = await request('/superadmin/stores', 'POST', { ...input, state: '', stateCode: '' }, token);
  assert.equal(created.status, 201);
  const { id, code, ...store } = await created.json();
  assert.deepEqual(store, input);
});

test('La ubicación se guarda al crear y editar y no se pierde con el endpoint anterior', async () => {
  const token = await login('superadmin@poketabla.com', 'Admin123!', 'SUPER_ADMIN');
  const location = { country: 'Colombia', countryCode: 'CO', state: 'Antioquia', stateCode: 'ANT', city: 'Medellín', place: 'Centro' };
  const input = { name: 'Tienda con ubicación', active: true, ...location };
  assert.equal((await request('/superadmin/stores', 'POST', input)).status, 401);
  assert.equal((await request('/superadmin/stores', 'POST', { ...input, countryCode: 'COL' }, token)).status, 400);
  const created = await request('/superadmin/stores', 'POST', input, token);
  assert.equal(created.status, 201);
  const { id, code, ...store } = await created.json();
  assert.deepEqual(store, input);
  const updated = await request('/superadmin/stores/' + id, 'PUT', { ...input, place: 'Local 2' }, token);
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).place, 'Local 2');
  const legacy = await request('/superadmin/stores', 'PUT', { id, name: input.name, city: input.city, active: true }, token);
  assert.equal(legacy.status, 200);
  for (const [index, publicStore] of [
    (await (await request('/stores')).json()).find((entry) => entry.id === id),
    (await (await request('/stores/' + id + '/standings', 'POST', { code })).json()).store
  ].entries()) {
    assert.deepEqual(publicStore, { ...location, name: input.name, id, place: 'Local 2', cardImage: '', tournamentCount: 0,
      ...(index === 1 ? { scoringConfig: { mode: 'standard', tiers: [], participationPoints: 0 } } : {}) });
  }
  const clear = await request('/superadmin/stores/' + id, 'PUT', { ...input, place: '', active: false }, token);
  assert.equal(clear.status, 200);
  assert.ok(!('place' in await clear.json()));
});

async function login(email, password, role) {
  const res = await request('/login', 'POST', { email, password });
  assert.equal(res.status, 200);
  const { user } = await res.json();
  const token = res.headers.get('set-cookie')?.match(/^poketabla_session=([^;]+)/)?.[1];
  assert.equal(user.role, role);
  assert.ok(token);
  assert.ok(!('hash' in user));
  return token;
}

async function changePassword(token, currentPassword, newPassword) {
  const result = await request('/change-password', 'POST', { currentPassword, newPassword }, token);
  assert.equal(result.status, 200);
  const session = result.headers.get('set-cookie');
  assert.match(session, /; HttpOnly; SameSite=Lax/);
  const newToken = session.match(/^poketabla_session=([^;]+)/)?.[1];
  assert.ok(newToken && newToken !== token);
  const { user } = await result.json();
  assert.equal(user.mustChangePassword, false);
  return newToken;
}

test('La cookie HttpOnly restaura la sesión, tiene prioridad y se elimina al salir', async () => {
  const res = await request('/login', 'POST', { email: 'superadmin@poketabla.com', password: 'Admin123!' });
  assert.equal(res.status, 200);
  const setCookie = res.headers.get('set-cookie');
  assert.match(setCookie, /^poketabla_session=[^;]+; Max-Age=28800; Path=\/;/);
  assert.match(setCookie, /; HttpOnly; SameSite=Lax/);
  assert.doesNotMatch(setCookie, /; Secure/);
  const payload = await res.json();
  assert.deepEqual(Object.keys(payload), ['user']);
  const headers = { Cookie: setCookie.split(';')[0], Authorization: 'Bearer invalid.token.value' };
  const me = await fetch(base + '/api/me', { headers });
  assert.equal(me.status, 200);
  assert.deepEqual(await me.json(), payload);
  const crossSite = await fetch(base + '/api/logout', {
    method: 'POST', headers: { ...headers, Origin: base, 'Sec-Fetch-Site': 'same-site' }
  });
  assert.equal(crossSite.status, 403);
  const logout = await fetch(base + '/api/logout', { method: 'POST', headers: { ...headers, Origin: base } });
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get('set-cookie'), /^poketabla_session=; Path=\/; Expires=Thu, 01 Jan 1970/);
  assert.equal((await request('/me')).status, 401);
  const secure = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
    body: JSON.stringify({ email: 'superadmin@poketabla.com', password: 'Admin123!' })
  });
  assert.equal(secure.status, 200);
  assert.match(secure.headers.get('set-cookie'), /; Secure;/);
});

test('El endpoint de salud responde sin sesión', async () => {
  const response = await request('/health');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test('La protección CSRF comprueba el origen y el referente en las mutaciones de la API', async () => {
  const token = await login('superadmin@poketabla.com', 'Admin123!', 'SUPER_ADMIN');
  const Cookie = 'poketabla_session=' + token;
  const check = (headers) => fetch(base + '/api/logout', { method: 'POST', headers });
  assert.equal((await check({ Cookie, Origin: base })).status, 204);
  assert.equal((await check({ Cookie, Referer: base + '/superadmin' })).status, 204);
  assert.equal((await check({ Cookie, Origin: 'https://app.example.test', 'X-Forwarded-Host': 'app.example.test, internal.test' })).status, 204);
  assert.equal((await check({ Authorization: 'Bearer ' + token })).status, 204);
  const proxied = { Cookie, 'X-Forwarded-Host': 'poketabla-api.onrender.com', 'Sec-Fetch-Site': 'same-origin' };
  assert.equal((await check({ ...proxied, Origin: appUrl })).status, 204);
  assert.equal((await check({ ...proxied, Referer: appUrl + '/superadmin' })).status, 204);
  for (const headers of [
    { Cookie, Origin: 'https://otro.example.test', Referer: base },
    { Cookie, Referer: 'https://otro.example.test/panel' },
    { Cookie, Origin: 'null', Referer: base },
    { Cookie },
    { Origin: 'https://otro.example.test' },
    { ...proxied, Origin: appUrl.replace('https:', 'http:') },
    { ...proxied, Origin: 'https://otro.example.test', Referer: appUrl },
    { ...proxied, Origin: appUrl, 'Sec-Fetch-Site': 'cross-site' }
  ]) {
    const rejected = await check(headers);
    assert.equal(rejected.status, 403);
    assert.deepEqual(await rejected.json(), { error: 'Solicitud bloqueada por protección CSRF.' });
  }
});

async function scores(code = 'PIKA2026') {
  const res = await request(storeUrl, 'POST', { code });
  assert.equal(res.status, 200);
  return res.json();
}

function workbookBuffer(rows, format, range) {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  if (range) sheet['!ref'] = range;
  XLSX.utils.book_append_sheet(book, sheet, 'Resultados');
  return XLSX.write(book, { type: 'buffer', bookType: format });
}

function uploadBuffer(mode, file, { format = 'xlsx', targetId = tourId, forceDuplicate, date, token = storeToken } = {}) {
  const form = new FormData();
  form.set('mode', mode);
  form.set('file', new Blob([file]), 'resultados.' + format);
  if (forceDuplicate !== undefined) form.set('forceDuplicate', forceDuplicate);
  if (date !== undefined) form.set('date', date);
  return request('/admin/tournaments/' + targetId + '/import', 'POST', form, token);
}

function fileImport(mode, rows, format = 'xlsx', targetId, range, token) {
  return uploadBuffer(mode, workbookBuffer(rows, format, range), { format, targetId, token });
}

async function importedPlayers() {
  const res = await request('/superadmin/stores/' + storeId + '/standings', 'GET', undefined, ownerToken);
  assert.equal(res.status, 200);
  return (await res.json()).tournaments.find((t) => t.id === tourId).players;
}

test('El directorio público solo enumera tiendas activas y nunca publica códigos ni jugadores', async () => {
  const res = await request('/stores');
  assert.equal(res.status, 200);
  const stores = await res.json();
  assert.equal(stores.length, 3);
  for (const store of stores) assert.deepEqual(Object.keys(store).sort(), ['cardImage', 'city', 'id', 'name', 'tournamentCount']);
  assert.equal(stores.find((s) => s.id === storeId).tournamentCount, 2);
  assert.equal((await request('/stores/no-existe')).status, 404);
});

test('Un código incorrecto devuelve 403 y el correcto muestra solo las tablas de su tienda', async () => {
  assert.equal((await request(storeUrl, 'POST', { code: 'CHAR2026' })).status, 403);
  assert.equal((await request(storeUrl, 'POST', {})).status, 403);
  const data = await scores(' pika2026 ');
  assert.equal(data.store.id, storeId);
  assert.equal(data.tournaments.length, 2);
  assert.equal(data.tournaments[0].players.length, 9);
  assert.equal(data.tournaments[0].players[0].position, 1);
  assert.ok(!('code' in data.store));
});

test('El administrador de tienda descarga la plantilla y solo administra su tienda', async () => {
  assert.equal((await request(templateUrl)).status, 401);
  storeToken = await login('admin@pokecenter.com', 'Tienda123!', 'STORE_ADMIN');
  assert.equal((await request('/admin/stores/ligakanto', 'GET', undefined, storeToken)).status, 403);
  assert.equal((await request('/admin/tournaments/ligakanto-1/template', 'GET', undefined, storeToken)).status, 403);
  assert.equal((await request('/superadmin/dashboard', 'GET', undefined, storeToken)).status, 403);
  const res = await request(templateUrl, 'GET', undefined, storeToken);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /plantilla-poketabla\.xlsx/);
  const book = XLSX.read(Buffer.from(await res.arrayBuffer()));
  const [headers] = XLSX.utils.sheet_to_json(book.Sheets.Resultados, { header: 1 });
  assert.deepEqual(headers, ['Jugador', 'POP ID', 'Categoría', 'Victorias', 'Empates', 'Derrotas', 'Puntos']);
});

test('La plantilla general de la tienda se descarga sin elegir torneo y se puede importar', async () => {
  assert.equal((await request('/store/template')).status, 401);
  const res = await request('/store/template', 'GET', undefined, storeToken);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="plantilla-poketabla.xlsx"');
  const buffer = Buffer.from(await res.arrayBuffer());
  const owner = await request('/store/template', 'GET', undefined,
    await login('superadmin@poketabla.com', 'Admin123!', 'SUPER_ADMIN'));
  assert.equal(owner.status, 200);
  assert.equal(owner.headers.get('content-disposition'), res.headers.get('content-disposition'));
  assert.deepEqual(readPlayers(Buffer.from(await owner.arrayBuffer()), '.xlsx'), readPlayers(buffer, '.xlsx'));
  const book = XLSX.read(buffer, { cellNF: true, sheetStubs: true });
  const sheet = book.Sheets.Resultados;
  const [headers] = XLSX.utils.sheet_to_json(sheet, { header: 1 });
  assert.deepEqual(headers, ['Jugador', 'ID Jugador', 'Puntos', 'Victorias', 'Derrotas', 'Empates', 'Decklist']);
  for (let row = 2; row <= 200; row++) {
    const cell = sheet['B' + row];
    assert.equal(cell?.z, '@', 'Formato de texto en B' + row);
    assert.equal(cell.t, row < 4 ? 's' : 'z');
  }
  assert.deepEqual(readPlayers(buffer, '.xlsx'), [
    { name: 'Ana Ejemplo', popId: '0001234', category: '', points: 7, wins: 2, losses: 0, ties: 1 },
    { name: 'Luis Ejemplo', popId: '0005678', category: '', points: 3, wins: 1, losses: 1, ties: 0 }
  ]);
  XLSX.utils.sheet_add_aoa(sheet, [['Jugador nuevo', '0042', 8]], { origin: 'A4' });
  const edited = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  assert.equal(readPlayers(edited, '.xlsx').at(-1).popId, '0042');
});

test('El administrador publica y restablece la imagen de su tienda, sin modificar otras tiendas', async () => {
  const path = '/admin/store/card-image';
  const jpeg = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } }).jpeg().toBuffer();
  const corruptJpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABgf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCpATonf//Z', 'base64');
  const fixtures = [
    ['png', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mN4tkQeAAQdAarZJE7mAAAAAElFTkSuQmCC'],
    ['jpeg', jpeg.toString('base64')],
    ['webp', 'UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoBAAEAAUAmJaACdLoB+AADsAD+7+5j/3T17T17T1/MH/8zRhKSPDQAAAA=']
  ];
  function form(bytes, name = 'banner.png') {
    const body = new FormData();
    body.set('file', new Blob([bytes], { type: 'image/png' }), name);
    return body;
  }
  const owner = await login('superadmin@poketabla.com', 'Admin123!', 'SUPER_ADMIN');
  assert.equal((await request(path, 'POST', form(Buffer.from(fixtures[0][1], 'base64')))).status, 401);
  assert.equal((await request(path, 'DELETE', undefined, owner)).status, 403);
  assert.equal((await (await request('/stores/' + storeId)).json()).cardImage, '');
  let lastCardImage;
  for (const [type, base64] of fixtures) {
    const upload = await request(path, 'POST', form(Buffer.from(base64, 'base64')), storeToken);
    assert.equal(upload.status, 200);
    const { cardImage } = await upload.json();
    assert.ok(cardImage.startsWith('data:image/' + type + ';base64,'));
    assert.equal((await sharp(Buffer.from(cardImage.split(',')[1], 'base64')).metadata()).format, type);
    lastCardImage = cardImage;
    assert.equal((await (await request('/admin/stores/' + storeId, 'GET', undefined, storeToken)).json()).store.cardImage, cardImage);
    const detail = await (await request('/stores/' + storeId)).json();
    assert.equal(detail.cardImage, cardImage);
    assert.ok(!('code' in detail));
    const stores = await (await request('/stores')).json();
    assert.equal(stores.find(({ id }) => id === storeId).cardImage, cardImage);
    assert.ok(stores.filter(({ id }) => id !== storeId).every((store) => store.cardImage === ''));
  }
  for (const body of [new FormData(), form('<svg xmlns="http://www.w3.org/2000/svg"/>'), form('not an image'),
    form(Buffer.from('89504e470d0a1a0a', 'hex')), form(corruptJpeg, 'corrupt.jpg'),
    form(Buffer.concat([Buffer.from(fixtures[0][1], 'base64'), Buffer.alloc(2 * 1024 * 1024 + 1)]))]) {
    const rejected = await request(path, 'POST', body, storeToken);
    assert.equal(rejected.status, 400);
    assert.match((await rejected.json()).error, /PNG, JPG o WebP/);
  }
  assert.equal((await (await request('/stores/' + storeId)).json()).cardImage, lastCardImage);
  const removed = await request(path, 'DELETE', undefined, storeToken);
  assert.equal(removed.status, 200);
  assert.deepEqual(await removed.json(), { cardImage: '' });
  assert.equal((await (await request('/stores/' + storeId)).json()).cardImage, '');
});

test('La recodificación reduce el tamaño de la imagen y elimina los metadatos EXIF', async () => {
  const original = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: 'white' } })
    .jpeg().withExif({ IFD0: { Artist: 'Metadata to remove' } }).toBuffer();
  assert.ok((await sharp(original).metadata()).exif);
  const body = new FormData();
  body.set('file', new Blob([original], { type: 'image/jpeg' }), 'large.jpg');
  const result = await request('/admin/store/card-image', 'POST', body, storeToken);
  assert.equal(result.status, 200);
  const { cardImage } = await result.json();
  const metadata = await sharp(Buffer.from(cardImage.split(',')[1], 'base64')).metadata();
  assert.deepEqual([metadata.width, metadata.height, metadata.exif], [1600, 800, undefined]);
  assert.equal((await request('/admin/store/card-image', 'DELETE', undefined, storeToken)).status, 200);
});

test('Excel reemplaza, CSV acumula por POP ID o nombre y el historial registra ambos', async () => {
  const res = await fileImport('replace', [
    ['Player', 'ID', 'Division', 'W', 'T', 'L', 'Points'],
    ['Ana Prueba', '00123', 'Máster', 2, 0, 1, 6], ['Luis Pérez', '', 'Sénior', 1, 0, 1, 3]
  ]);
  assert.equal(res.status, 201);
  assert.equal((await res.json()).rows, 2);
  assert.equal((await scores()).tournaments[0].players.length, 2);
  const extra = await fileImport('accumulate', [
    ['Nombre', 'POP ID', 'Victorias', 'Empates', 'Derrotas', 'Puntos'],
    ['Ana López', '00123', 1, 1, 0, 4], ['Luis Perez', '', 0, 1, 1, 1]
  ], 'csv');
  assert.equal(extra.status, 201);
  const [ana, luis] = (await scores()).tournaments[0].players;
  assert.deepEqual(ana, { name: 'Ana López', popId: '00123', category: 'Máster', wins: 3, ties: 1, losses: 1, points: 10, position: 1 });
  assert.equal(luis.points, 4);
  assert.equal(luis.losses, 2);
  const panel = await (await request('/admin/stores/' + storeId, 'GET', undefined, storeToken)).json();
  assert.deepEqual(panel.uploads.map((u) => u.mode), ['accumulate', 'replace']);
  assert.equal(panel.uploads[0].filename, 'resultados.csv');
});

test('Las hojas vacías, columnas ausentes y puntos inválidos no cambian las tablas', async () => {
  const before = await scores();
  for (const rows of [[['Jugador', 'Puntos']], [['Nombre']], [['Jugador', 'Puntos'], ['Ana', -5]]]) {
    const res = await fileImport('replace', rows, 'xls');
    assert.equal(res.status, 400);
    assert.ok((await res.json()).error);
  }
  assert.deepEqual(await scores(), before);
});

test('El CSV UTF-8 sin BOM conserva los acentos en la clasificación publicada', async () => {
  const tournamentId = storeId + '-2';
  const form = new FormData();
  form.set('mode', 'replace');
  form.set('file', new Blob(['Jugador,Categoría,Puntos\nAna Móvil,Sénior,12\n']), 'resultados.csv');
  const res = await request('/admin/tournaments/' + tournamentId + '/import', 'POST', form, storeToken);
  assert.equal(res.status, 201);
  const { tournaments } = await scores();
  const [player] = tournaments.find((tournament) => tournament.id === tournamentId).players;
  assert.equal(player.name, 'Ana Móvil');
  assert.equal(player.category, 'Sénior');
});

const weeklyId = storeId + '-2';
const weeklyScores = async () => (await scores()).tournaments.find((t) => t.id === weeklyId).players;

test('Excel encuentra los encabezados entre títulos y filas vacías e ignora las notas', async () => {
  const headers = ['Nombre del jugador', 'ID. POP', 'Categoría', 'Puntos totáles', 'Ganadas', 'Perdidas', 'Empatadas', 'Observaciones'];
  const file = workbookBuffer([
    [], ['Liga Semanal PokéCenter - Jornada 1'], [], headers,
    ['Lucía Pérez', '0008123', 'Máster', 7, 2, 0, 1], [],
    ['', '', '', '', '', '', '', 'Mesa revisada'],
    ['José Ángel Muñoz', '0009314', 'Sénior', 6, 2, 1, 0],
    ['* Pendiente de revisar mesa 4'], ['Nota: resultados confirmados']
  ], 'xlsx');
  const res = await uploadBuffer('replace', file, { targetId: weeklyId });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).rows, 2);
  const players = await weeklyScores();
  assert.deepEqual(players, [
    { name: 'Lucía Pérez', popId: '0008123', category: 'Máster', points: 7, wins: 2, losses: 0, ties: 1, position: 1 },
    { name: 'José Ángel Muñoz', popId: '0009314', category: 'Sénior', points: 6, wins: 2, losses: 1, ties: 0, position: 2 }
  ]);
  for (const [rows, error] of [
    [[[], [], headers, ['Ana', '', '', 'siete']], /fila 4/],
    [[['Liga Semanal'], [], headers, ['Ana', '', '', { t: 'e', v: 7, f: '1/0' }]], /celda D4.*#DIV\/0!/],
    [[headers, ['Nota: sin resultados']], /no contiene jugadores/],
    [[...Array.from({ length: 10 }, (_, i) => ['Mesa ' + i]), headers], /primeras 10 filas/]
  ]) {
    const rejected = await fileImport('replace', rows, 'xlsx', weeklyId);
    assert.equal(rejected.status, 400);
    assert.match((await rejected.json()).error, error);
  }
  assert.deepEqual(await weeklyScores(), players);
});

test('Sumar puntos combina nombres con acentos y espacios y confirma recargas; reemplazar no suma', async () => {
  const first = workbookBuffer([['Jugador', 'Puntos'], ['Lucía Pérez', 4], ['Carlos Ruiz', 3]], 'xlsx');
  const second = workbookBuffer([['Nombre jugador', 'Total puntos'], ['LUCIA   PEREZ', 3], ['Carlos Ruiz', 2]], 'xlsx');
  const replace = await uploadBuffer('replace', first, { targetId: weeklyId });
  assert.equal(replace.status, 201);
  const original = await replace.json();
  assert.match(original.fileHash, /^[a-f0-9]{64}$/);
  const initial = await weeklyScores();

  const duplicate = await uploadBuffer('accumulate', first, { targetId: weeklyId, forceDuplicate: 'false' });
  assert.equal(duplicate.status, 409);
  assert.deepEqual(await duplicate.json(), {
    error: 'Este mismo archivo ya fue cargado en este torneo. Si quieres volver a sumar sus puntos, confirma la recarga.',
    duplicateUpload: true, previousUpload: original
  });
  assert.deepEqual(await weeklyScores(), initial);
  const history = await request('/admin/stores/' + storeId, 'GET', undefined, storeToken).then((res) => res.json());
  assert.deepEqual(history.uploads.filter((entry) => entry.fileHash === original.fileHash), [original]);

  assert.equal((await uploadBuffer('accumulate', second, { targetId: weeklyId })).status, 201);
  assert.deepEqual((await weeklyScores()).map(({ name, points }) => [name, points]), [['LUCIA   PEREZ', 7], ['Carlos Ruiz', 5]]);
  const repeated = await uploadBuffer('accumulate', first, { targetId: weeklyId, forceDuplicate: 'true' });
  assert.equal(repeated.status, 201);
  assert.equal((await repeated.json()).fileHash, original.fileHash);
  assert.deepEqual((await weeklyScores()).map(({ points }) => points), [11, 8]);
  assert.equal((await uploadBuffer('replace', first, { targetId: weeklyId })).status, 201);
  assert.deepEqual(await weeklyScores(), initial);
});

test('ID POP tiene prioridad sobre ID y los jugadores con prefijo de nota conservan sus resultados', async () => {
  const res = await fileImport('replace', [
    ['ID', 'Jugador', 'ID POP', 'Puntos', 'Victorias', 'Derrotas', 'Empates'],
    ['1', '* Ana', '0008123'], ['2', '* Beto', '', '', 1], ['3', '* Ceci', '', '', '', 1],
    ['4', 'Nota: Dani', '', '', '', '', 0], ['5', 'Nota: revisar mesa 4']
  ], 'xlsx', weeklyId);
  assert.equal(res.status, 201);
  assert.equal((await res.json()).rows, 4);
  const players = await weeklyScores();
  assert.deepEqual(players.find(({ name }) => name === '* Ana')?.popId, '0008123');
  assert.deepEqual(players.find(({ name }) => name === '* Beto')?.wins, 1);
  assert.deepEqual(players.find(({ name }) => name === '* Ceci')?.losses, 1);
  assert.deepEqual(players.find(({ name }) => name === 'Nota: Dani')?.ties, 0);
  assert.ok((players.filter(({ name }) => name !== '* Ana')).every(({ popId }) => !popId));
  const invalid = await fileImport('replace', [
    ['Jugador', 'Puntos', 'Victorias'], ['* Eva', '', 'muchas']
  ], 'xlsx', weeklyId);
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /fila 2/);
  assert.deepEqual(await weeklyScores(), players);
});

test('La carga respeta la separación histórica de nombres y rechaza coincidencias por espacios ambiguas', () => {
  const player = (name, points) => ({ name, points, popId: '', category: '', wins: 0, losses: 0, ties: 0 });
  const existing = [player('Lucía Pérez', 4), player('Lucía   Pérez', 10)];
  assert.deepEqual(mergePlayers(existing, [player('LUCIA PEREZ', 3), player('LUCIA   PEREZ', 5)], true),
    [player('LUCIA PEREZ', 7), player('LUCIA   PEREZ', 15)]);
  assert.throws(() => mergePlayers(existing, [player('LUCÍA  PÉREZ', 5)], true), /Incluye el POP ID/);
  assert.deepEqual(mergePlayers([], [player('Lucía   Pérez', 4)], true), [player('Lucía   Pérez', 4)]);
});

test('El superadministrador crea tiendas y cuentas, y ve tablas sin código para soporte', async () => {
  ownerToken = await login('superadmin@poketabla.com', 'Admin123!', 'SUPER_ADMIN');
  const supportUrl = '/superadmin/stores/' + storeId + '/standings';
  assert.equal((await request(supportUrl, 'GET', undefined, storeToken)).status, 403);
  const support = await request(supportUrl, 'GET', undefined, ownerToken);
  assert.equal(support.status, 200);
  const supportView = await support.json();
  assert.ok(supportView.tournaments.every(({ players }) => players.every(({ id, decklist }) => id && decklist === '')));
  assert.deepEqual({ ...supportView, tournaments: supportView.tournaments.map(({ players, ...tournament }) => ({
    ...tournament, players: players.map(({ id, decklist, ...player }) => player)
  })) }, await scores());
  const storeDetails = { name: 'Tienda de prueba', city: 'Pereira', active: true };
  for (const field of ['name', 'city']) {
    const invalid = await request('/superadmin/stores', 'PUT', { ...storeDetails, [field]: '   ' }, ownerToken);
    assert.equal(invalid.status, 400);
  }
  const res = await request('/superadmin/stores', 'PUT', { name: 'Tienda de prueba', city: 'Pereira', active: true }, ownerToken);
  assert.equal(res.status, 201);
  const store = await res.json();
  assert.ok(store.code);
  const empty = await request('/stores/' + store.id + '/standings', 'POST', { code: store.code });
  assert.equal(empty.status, 200);
  assert.deepEqual((await empty.json()).tournaments, []);
  const account = { storeId: store.id, name: 'Administradora', email: 'admin@example.test', password: 'NuevaClave!' };
  for (const invalidFields of [{ name: '   ' }, { email: 'qa@localhost' }, { password: '1234567' }, { password: 'é'.repeat(37) }]) {
    const invalid = await request('/superadmin/users', 'POST', { ...account, ...invalidFields }, ownerToken);
    assert.equal(invalid.status, 400);
  }
  const created = await request('/superadmin/users', 'POST', account, ownerToken);
  assert.equal(created.status, 201);
  const user = await created.json();
  assert.equal(user.storeId, store.id);
  assert.equal(user.mustChangePassword, true);
  assert.deepEqual(user.welcomeEmail, { sent: false, reason: 'El envío de correo no está configurado.' });
  assert.equal((await request('/superadmin/users', 'POST', account, ownerToken)).status, 409);
  const temporary = await login(account.email, account.password, 'STORE_ADMIN');
  assert.equal((await (await request('/me', 'GET', undefined, temporary)).json()).user.mustChangePassword, true);
  for (const panel of ['/admin/stores/' + store.id, '/superadmin/dashboard', '/store/template']) {
    const blocked = await request(panel, 'GET', undefined, temporary);
    assert.equal(blocked.status, 403);
    assert.deepEqual(await blocked.json(), { error: 'Debes cambiar tu contraseña temporal antes de continuar.' });
  }
  for (const [currentPassword, newPassword] of [
    ['NoEsLaClave!', 'MiClavePrivada!'], [account.password, account.password], [account.password, 'Corta']
  ]) {
    assert.equal((await request('/change-password', 'POST', { currentPassword, newPassword }, temporary)).status, 400);
  }
  const token = await changePassword(temporary, account.password, 'MiClavePrivada!');
  assert.equal((await request('/me', 'GET', undefined, temporary)).status, 401);
  assert.equal((await request('/admin/stores/' + store.id, 'GET', undefined, token)).status, 200);
  const audit = await (await request('/superadmin/audit-logs', 'GET', undefined, ownerToken)).json();
  assert.deepEqual(audit.find(({ action, targetId }) => action === 'auth.password_change' && targetId === user.id)?.details, {});
  const reassigned = await request('/superadmin/users/' + user.id, 'PATCH', { password: 'OtraClave2026!' }, ownerToken);
  assert.equal(reassigned.status, 200);
  assert.equal((await reassigned.json()).mustChangePassword, true);
  assert.equal((await request('/admin/session', 'GET', undefined, token)).status, 401);
  assert.equal((await request('/superadmin/users/' + user.id, 'PATCH', { active: false }, ownerToken)).status, 200);
  assert.equal((await request('/login', 'POST', { email: account.email, password: 'OtraClave2026!' })).status, 401);
  assert.equal((await request('/superadmin/users/' + user.id, 'DELETE', undefined, ownerToken)).status, 204);
  assert.equal((await request('/superadmin/stores', 'PUT', { ...store, active: false }, ownerToken)).status, 200);
  assert.ok(!(await (await request('/stores')).json()).some((item) => item.id === store.id));
  assert.equal((await request('/stores/' + store.id + '/standings', 'POST', { code: store.code })).status, 404);
});

test('La recuperación de contraseña no revela cuentas y usa enlaces privados, con caducidad y de un solo uso', async (t) => {
  const account = { storeId, name: 'Cuenta recuperación', email: 'recuperacion@example.test', password: 'ClaveTemporal!' };
  const created = await request('/superadmin/users', 'POST', account, ownerToken);
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const path = '/superadmin/users/' + id + '/reset-link';
  assert.equal((await request(path, 'POST')).status, 401);
  assert.equal((await request(path, 'POST', undefined, storeToken)).status, 403);
  const temporary = await login(account.email, account.password, 'STORE_ADMIN');

  const found = await request('/forgot-password', 'POST', { email: account.email.toUpperCase() });
  const unknown = await request('/forgot-password', 'POST', { email: 'desconocido@example.test' });
  assert.equal(found.status, 200);
  assert.equal(unknown.status, 200);
  assert.deepEqual(await found.json(), await unknown.json());
  const dashboardUser = async () => (await (await request('/superadmin/dashboard', 'GET', undefined, ownerToken)).json())
    .users.find((entry) => entry.id === id);
  assert.ok((await dashboardUser()).passwordResetRequestedAt);
  const generate = async () => {
    const result = await request(path, 'POST', undefined, ownerToken);
    assert.equal(result.status, 200);
    const { resetPath, expiresAt } = await result.json();
    assert.match(resetPath, /^\/restablecer-contrasena\?token=[a-f0-9]{64}$/);
    return { token: resetPath.split('=')[1], expiresAt };
  };
  const reset = (token, newPassword = 'MiClaveRecuperada!') => request('/reset-password', 'POST', { token, newPassword });
  const expired = await generate();
  assert.equal((await dashboardUser()).passwordResetRequestedAt, null);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(expired.expiresAt) });
  try { assert.equal((await reset(expired.token)).status, 400); }
  finally { t.mock.timers.reset(); }
  const { token } = await generate();
  const persisted = await readFile(dbPath, 'utf8');
  assert.ok(!persisted.includes(token));
  assert.match(JSON.parse(persisted).users.find((entry) => entry.id === id).passwordResetTokenHash, /^[a-f0-9]{64}$/);
  assert.equal((await reset(token, 'Corta')).status, 400);
  const samePassword = await reset(token, account.password);
  assert.equal(samePassword.status, 400);
  assert.deepEqual(await samePassword.json(), { error: 'La nueva contraseña debe ser diferente a la contraseña actual.' });
  assert.equal((await dashboardUser()).mustChangePassword, true);
  assert.equal((await reset(token)).status, 200);
  assert.equal((await reset(token)).status, 400);
  assert.equal((await request('/me', 'GET', undefined, temporary)).status, 401);
  assert.equal((await request('/login', 'POST', { email: account.email, password: account.password })).status, 401);
  const newSession = await login(account.email, 'MiClaveRecuperada!', 'STORE_ADMIN');
  assert.equal((await request('/admin/stores/' + storeId, 'GET', undefined, newSession)).status, 200);
  assert.equal((await dashboardUser()).mustChangePassword, false);
  const audit = await (await request('/superadmin/audit-logs', 'GET', undefined, ownerToken)).json();
  for (const action of ['auth.password_reset_request', 'auth.password_reset_link', 'auth.password_reset_complete']) {
    assert.ok(audit.some((entry) => entry.action === action && entry.targetId === id));
  }
  assert.ok(!JSON.stringify(audit).includes(token));
});

test('La solicitud de recuperación no modifica ni registra eventos para el superadministrador', async () => {
  const before = await readFile(dbPath, 'utf8');
  const owner = JSON.parse(before).users.find((user) => user.role === 'SUPER_ADMIN' && user.active);
  assert.ok(owner);

  const result = await request('/forgot-password', 'POST', { email: owner.email });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), {
    message: 'Si el correo está registrado, se envió la solicitud al administrador general.'
  });
  assert.ok((await readFile(dbPath, 'utf8')) === before, 'No se debe modificar el estado ni la auditoría.');
});

test('Los torneos activos aparecen en el directorio y regenerar invalida el código anterior', async () => {
  const url = '/admin/stores/' + storeId;
  const created = await request(url + '/tournaments', 'PUT', { name: 'Nuevo torneo', active: true }, storeToken);
  assert.equal(created.status, 201);
  const tournament = await created.json();
  assert.equal((await scores()).tournaments.length, 3);
  assert.equal((await request(url + '/tournaments', 'PUT', { ...tournament, active: false }, storeToken)).status, 200);
  const regenerated = await request(url + '/code', 'POST', undefined, storeToken);
  assert.equal(regenerated.status, 200);
  const { code } = await regenerated.json();
  assert.notEqual(code, 'PIKA2026');
  assert.equal((await request(storeUrl, 'POST', { code: 'PIKA2026' })).status, 403);
  assert.equal((await scores(code)).tournaments.length, 2);
  const reopened = (await createApp({ ...options, dbPath })).listen(0, '127.0.0.1');
  try {
    await once(reopened, 'listening');
    const result = await fetch('http://127.0.0.1:' + reopened.address().port + '/api' + storeUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code })
    });
    assert.equal(result.status, 200);
    assert.equal((await result.json()).tournaments[0].players[0].points, 10);
  } finally { await new Promise((resolve) => reopened.close(resolve)); }
});

test('La API independiente no sirve rutas de Angular y devuelve un 404 JSON para recursos desconocidos', async () => {
  for (const route of ['/', '/login', '/tienda/pokecenter', '/superadmin']) {
    const res = await fetch(base + route);
    assert.equal(res.status, 404);
  }
  const res = await request('/recurso-que-no-existe');
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, 'No se encontró el recurso.');
});
test('Revocar una cuenta durante una carga impide publicar resultados o cambios en el historial', async () => {
  const account = { storeId, name: 'Cuenta revocada', email: 'revocada@example.test', password: 'ClaveTemporal!' };
  const created = await request('/superadmin/users', 'POST', account, ownerToken);
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const token = await changePassword(await login(account.email, account.password, 'STORE_ADMIN'), account.password, 'ClaveDeRevocacion!');
  const before = await (await request('/admin/stores/' + storeId, 'GET', undefined, ownerToken)).json();
  const boundary = 'poketabla-upload-test';
  const firstChunk = Promise.withResolvers();
  const result = Promise.withResolvers();
  const observeUpload = (req) => {
    if (req.headers['x-test-upload'] === boundary) req.once('data', firstChunk.resolve);
  };
  server.prependListener('request', observeUpload);
  const upload = httpRequest(base + '/api' + importUrl, { method: 'POST', headers: {
    Authorization: 'Bearer ' + token, 'Content-Type': 'multipart/form-data; boundary=' + boundary, 'X-Test-Upload': boundary
  } }, result.resolve);
  upload.on('error', (error) => { firstChunk.reject(error); result.reject(error); });
  upload.setTimeout(5000, () => upload.destroy(new Error('La carga de prueba agotó el tiempo.')));
  try {
    upload.write('--' + boundary + '\r\nContent-Disposition: form-data; name="mode"\r\n\r\nreplace\r\n');
    await Promise.race([firstChunk.promise, result.promise.then(() => assert.fail('La carga terminó antes de revocar la cuenta.'))]);
    const revoked = await request('/superadmin/users/' + id, 'PATCH', { active: false }, ownerToken);
    assert.equal(revoked.status, 200);
    upload.end('--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="resultados.csv"\r\n' +
      'Content-Type: text/csv\r\n\r\nJugador,Puntos\r\nReemplazo,99\r\n--' + boundary + '--\r\n');
    const response = await result.promise;
    response.resume();
    assert.equal(response.statusCode, 401);
    const after = await (await request('/admin/stores/' + storeId, 'GET', undefined, ownerToken)).json();
    assert.deepEqual(after, before);
  } finally {
    upload.destroy();
    server.removeListener('request', observeUpload);
  }
});

test('La importación valida el número real de Excel, no el formato que se muestra', async () => {
  const headers = ['Jugador', 'Puntos', 'Victorias'];
  const whole = await fileImport('replace', [headers, ['Ana', { t: 'n', v: 12, z: '0.00' }, { t: 'n', v: 4, z: '0.00' }]]);
  assert.equal(whole.status, 201);
  const before = await importedPlayers();
  assert.equal(before[0].points, 12);
  assert.equal(before[0].wins, 4);
  const fractional = await fileImport('replace', [headers, ['Ana', { t: 'n', v: 12.4, z: '0' }, 4]]);
  assert.equal(fractional.status, 400);
  assert.deepEqual(await importedPlayers(), before);
});

test('Una celda de Puntos vacía vale cero sin quitar el requisito de la columna', async () => {
  const imported = await fileImport('replace', [['Jugador', 'Puntos', 'Victorias'], ['Ana', null, 1], ['Luis', ' ', 0]]);
  assert.equal(imported.status, 201);
  assert.deepEqual((await importedPlayers()).map(({ name, points, wins }) => [name, points, wins]),
    [['Ana', 0, 1], ['Luis', 0, 0]]);
  assert.equal((await fileImport('replace', [['Jugador', 'Victorias'], ['Ana', 1]])).status, 400);
});

test('Los errores de fórmula se rechazan con la celda y el error de Excel sin alterar la tabla', async () => {
  const before = await importedPlayers();
  const headers = ['Jugador', 'Puntos', 'Victorias'];
  for (const [code, formula, error, address] of [
    [7, '1/0', '#DIV/0!', 'B2'], [15, '1+"texto"', '#VALUE!', 'C2'], [23, '#REF!', '#REF!', 'B2']
  ]) {
    const cell = { t: 'e', v: code, f: formula };
    const row = address === 'C2' ? ['Ana', 7, cell] : ['Ana', cell, 1];
    const res = await fileImport('replace', [headers, row]);
    assert.equal(res.status, 400);
    const { error: message } = await res.json();
    assert.ok(message.includes('Revisa la celda ' + address));
    assert.ok(message.includes(error));
  }
  assert.deepEqual(await importedPlayers(), before);
});

test('Los errores de fórmula en columnas sin asignar no impiden importar resultados', async () => {
  const headers = [undefined, 'Jugador', 'Puntos', 'Notas', 'Points'];
  const formulaError = { t: 'e', v: 7, f: '1/0' };
  const res = await fileImport('replace', [
    headers,
    [undefined, 'Ana', 7, formulaError, formulaError],
    [undefined, undefined, undefined, { t: 'e', v: 0, f: 'A1 C1' }]
  ], 'xlsx', tourId, 'B1:E3');
  assert.equal(res.status, 201);
  assert.equal((await res.json()).rows, 1);
  assert.deepEqual((await importedPlayers()).map(({ name, points }) => [name, points]), [['Ana', 7]]);
});

test('Excel conserva el formato de los campos de texto pero usa el valor real de las estadísticas', async () => {
  const offset = [undefined, undefined];
  const header = ['Jugador', 'POP ID', 'Categoría', 'Victorias', 'Puntos'];
  const formatted = await fileImport('replace', [
    [],
    [...offset, ...header],
    [...offset, { t: 'n', v: 3, z: '"Jugador "00' }, { t: 'n', v: 12345, z: '0000000' },
      { t: 'n', v: 1, z: '"Div-"00' }, { t: 'n', v: 4, z: '0.00' }, { t: 'n', v: 12, z: 'm/d/yyyy' }]
  ], 'xlsx', tourId, 'C2:G3');
  assert.equal(formatted.status, 201);
  assert.deepEqual(await importedPlayers(),
    [{ name: 'Jugador 03', popId: '0012345', category: 'Div-01', wins: 4, ties: 0, losses: 0, points: 12, position: 1,
      id: resultId({ popId: '0012345' }), decklist: '' }]);
  assert.equal((await fileImport('accumulate', [header, ['Jugador 03', '0012345', '', 1, 3]], 'csv')).status, 201);
  assert.deepEqual(await importedPlayers(),
    [{ name: 'Jugador 03', popId: '0012345', category: 'Div-01', wins: 5, ties: 0, losses: 0, points: 15, position: 1,
      id: resultId({ popId: '0012345' }), decklist: '' }]);
});

test('Los jugadores con y sin POP ID no se fusionan, aunque compartan nombre', async () => {
  const headers = ['Jugador', 'POP ID', 'Puntos'];
  for (const initial of [[['Ana', '', 1], ['Ana', '001', 2]], [['Ana', '001', 2], ['Ana', '', 1]]]) {
    const [first, second] = initial;
    assert.equal((await fileImport('replace', [headers, first])).status, 201);
    assert.equal((await uploadBuffer('accumulate', workbookBuffer([headers, second], 'xlsx'), { forceDuplicate: 'true' })).status, 201);
    assert.deepEqual((await importedPlayers()).map(({ popId, points }) => [popId, points]), [['001', 2], ['', 1]]);
  }
  const updates = [['Ana María', '001', 4], ['ANA', '', 3]];
  assert.equal((await fileImport('accumulate', [headers, ...updates])).status, 201);
  assert.deepEqual((await importedPlayers()).map(({ name, popId, points }) => [name, popId, points]),
    [['Ana María', '001', 6], ['ANA', '', 4]]);
});

test('Las cargas de 5.000 jugadores acumulan resultados y detectan duplicados sin publicar cambios', async () => {
  const headers = ['Jugador', 'POP ID', 'Puntos'];
  const rows = Array.from({ length: 5000 }, (_, i) => ['Jugador ' + i, i % 2 ? 'POP-' + i : '', 1]);
  assert.equal((await fileImport('replace', [headers, ...rows])).status, 201);
  assert.equal((await fileImport('accumulate', [headers, ...rows.toReversed()])).status, 201);
  const before = await importedPlayers();
  assert.equal(before.length, 5000);
  assert.ok(before.every(({ points }) => points === 2));
  const duplicate = await fileImport('accumulate', [headers, rows[0], rows[0]]);
  assert.equal(duplicate.status, 400);
  assert.match((await duplicate.json()).error, /repetido/);
  assert.deepEqual(await importedPlayers(), before);
});

test('La comparación de nombres conserva la eñe e ignora mayúsculas y tildes de vocales', async () => {
  const headers = ['Jugador', 'Puntos'];
  assert.equal((await fileImport('replace', [headers, ['José Peña', 1], ['José Pena', 2]])).status, 201);
  assert.equal((await fileImport('accumulate', [headers, ['JOSE PEN\u0303A', 3], ['JOSE PENA', 5]])).status, 201);
  assert.deepEqual((await importedPlayers()).map(({ name, points }) => [name.normalize('NFC'), points]),
    [['JOSE PENA', 7], ['JOSE PEÑA', 4]]);
});

test('Dos torneos con el mismo nombre tienen IDs distintos y reciben sus propias cargas', async () => {
  const endpoint = '/admin/stores/' + storeId;
  const name = 'Liga con nombre compartido';
  const ids = [];
  for (let i = 1; i <= 2; i++) {
    const created = await request(endpoint + '/tournaments', 'PUT', { name, active: true }, storeToken);
    assert.equal(created.status, 201);
    const { id } = await created.json();
    ids.push(id);
    assert.equal((await fileImport('replace', [['Jugador', 'Puntos'], ['Jugador ' + i, i]], 'xlsx', id)).status, 201);
  }
  assert.notEqual(ids[0], ids[1]);
  const panel = await (await request(endpoint, 'GET', undefined, storeToken)).json();
  assert.deepEqual(panel.tournaments.filter((t) => t.name === name).map((t) => t.id), ids);
  const support = await (await request('/superadmin/stores/' + storeId + '/standings', 'GET', undefined, ownerToken)).json();
  assert.deepEqual(support.tournaments.filter((t) => t.name === name).map((t) => [t.id, t.players[0].points]),
    [[ids[0], 1], [ids[1], 2]]);
});

test('Un administrador no puede leer ni modificar los datos de otra tienda', async () => {
  const token = await login('admin@pokecenter.com', 'Tienda123!', 'STORE_ADMIN');
  const otherStore = '/admin/stores/ligakanto';
  const otherTournament = '/admin/tournaments/ligakanto-1';
  const tournament = { name: 'Torneo de prueba', active: true };
  const edits = [
    [otherStore, 'GET'],
    [otherStore + '/code', 'POST'],
    [otherStore + '/tournaments', 'PUT', tournament],
    [otherStore + '/tournaments', 'PUT', { ...tournament, id: 'ligakanto-1' }],
    [otherTournament + '/template', 'GET']
  ];
  for (const [path, method, body] of edits) {
    assert.equal((await request(path, method, body, token)).status, 403, method + ' ' + path);
  }
  assert.equal((await fileImport('replace', [['Jugador', 'Puntos'], ['Jugador de prueba', 3]],
    'xlsx', 'ligakanto-1', undefined, token)).status, 403);
  assert.equal((await request('/admin/stores/pokecenter/tournaments', 'PUT',
    { ...tournament, id: 'ligakanto-1' }, token)).status, 404);
  assert.equal((await request(otherTournament, 'DELETE', undefined, token)).status, 404);
  const standings = await request('/stores/ligakanto/standings', 'POST', { code: 'CHAR2026' });
  assert.equal(standings.status, 200);
  const data = await standings.json();
  assert.equal(data.tournaments.length, 1);
  assert.equal(data.tournaments[0].name, 'Liga Kanto Estándar');
  assert.equal(data.tournaments[0].playerCount, 7);
});

test('La auditoría TOM conserva la decklist en JSON, permite editarla y no la publica', async () => {
  const created = await request('/admin/stores/' + storeId + '/tournaments', 'PUT', { name: 'Auditoría TOM', active: true }, storeToken);
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const resultsPath = '/admin/tournaments/' + id + '/results';
  const results = async (token) => {
    const result = await request(resultsPath, 'GET', undefined, token);
    assert.equal(result.status, 200);
    return result.json();
  };
  assert.deepEqual(await results(storeToken), []);
  const tdf = Buffer.from('<tournament><players><player userid="0042" decklist="4 Pikachu"><firstname>Eva</firstname></player></players>' +
    '<rounds><round><matches><match outcome="5"><player1 userid="0042"/></match></matches></round></rounds></tournament>');
  assert.equal((await uploadBuffer('replace', tdf, { format: 'tdf', targetId: id })).status, 201);
  const [player] = await results(storeToken);
  assert.deepEqual([player.popId, player.points, player.decklist], ['0042', 3, '4 Pikachu']);
  const path = '/store/tournaments/' + id + '/results/' + player.id + '/decklist';
  const other = await login('admin@ligakanto.com', 'Tienda123!', 'STORE_ADMIN');
  assert.equal((await request(resultsPath, 'GET', undefined, other)).status, 403);
  assert.equal((await request(path, 'PATCH', { decklist: '4 Mew' }, other)).status, 403);
  assert.equal((await request(path, 'PATCH', { decklist: 'x'.repeat(10_001) }, storeToken)).status, 400);
  assert.equal((await request('/store/tournaments/' + id + '/results/no-existe/decklist', 'PATCH', { decklist: '' }, storeToken)).status, 404);
  assert.equal((await request(path, 'PATCH', { decklist: ' 4 Mew\n3 Rare Candy ' }, storeToken)).status, 200);
  assert.equal((await fileImport('replace', [['Jugador', 'POP ID', 'Puntos'], ['Eva', '0042', 9]], 'xlsx', id)).status, 201);
  assert.equal((await results(ownerToken))[0].decklist, '4 Mew\n3 Rare Candy');
  const stored = JSON.parse(await readFile(dbPath, 'utf8'));
  assert.equal(stored.tournaments.find((entry) => entry.id === id).players[0].decklist, '4 Mew\n3 Rare Candy');
  const { code } = stored.stores.find((entry) => entry.id === storeId);
  assert.equal(Object.hasOwn((await scores(code)).tournaments.find((entry) => entry.id === id).players[0], 'decklist'), false);
  assert.equal((await request(path, 'PATCH', { decklist: '' }, storeToken)).status, 200);
  assert.equal((await results(storeToken))[0].decklist, '');
});

test('Solo el superadministrador puede acceder a las operaciones de administración general', async () => {
  const token = await login('admin@pokecenter.com', 'Tienda123!', 'STORE_ADMIN');
  for (const [path, method] of [
    ['/superadmin/dashboard', 'GET'],
    ['/superadmin/stores', 'PUT'],
    ['/superadmin/stores/ligakanto/standings', 'GET'],
    ['/superadmin/users', 'POST'],
    ['/superadmin/users/ligakanto-admin', 'PATCH'],
    ['/superadmin/users/ligakanto-admin', 'DELETE']
  ]) {
    assert.equal((await request(path, method)).status, 401, method + ' ' + path);
    assert.equal((await request(path, method, undefined, token)).status, 403, method + ' ' + path);
  }
});

test('La clasificación exige el código de esa tienda aun con una sesión de otra tienda', async () => {
  const token = await login('admin@pokecenter.com', 'Tienda123!', 'STORE_ADMIN');
  const path = '/stores/ligakanto/standings';
  for (const body of [undefined, {}, { code: 'MEW2026' }]) {
    assert.equal((await request(path, 'POST', body)).status, 403);
    assert.equal((await request(path, 'POST', body, token)).status, 403);
  }
});

test('La API rechaza credenciales ausentes y encabezados de autorización inválidos', async () => {
  for (const path of ['/admin/session', '/admin/stores/pokecenter', templateUrl, '/superadmin/dashboard']) {
    for (const authorization of [undefined, 'Basic abc', 'Bearer', 'Bearer invalid.token.value']) {
      const headers = authorization ? { Authorization: authorization } : {};
      const response = await fetch(base + '/api' + path, { headers });
      assert.equal(response.status, 401, path);
      assert.deepEqual(await response.json(), { error: 'Inicia sesión para continuar.' });
    }
  }
});

test('El historial administrativo persiste acciones sin secretos y solo es visible para el superadministrador', async () => {
  const path = '/superadmin/audit-logs';
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, 'GET', undefined, storeToken)).status, 403);
  const result = await request(path, 'GET', undefined, ownerToken);
  assert.equal(result.status, 200);
  const records = await result.json();
  assert.ok(records.length <= 100);
  assert.ok(records.every(({ createdAt }, i) => !i || createdAt <= records[i - 1].createdAt));
  const actions = new Set(records.map(({ action }) => action));
  for (const action of ['auth.login', 'store.create', 'store.update', 'user.create', 'user.update', 'user.delete',
    'standings.upload', 'store.card_image.update', 'store.card_image.delete']) assert.ok(actions.has(action), action);
  const log = records.find(({ action, details }) => action === 'user.update' && details.passwordChanged);
  assert.equal(log.actorEmail, 'superadmin@poketabla.com');
  assert.equal(log.ip, '127.0.0.1');
  assert.equal(log.targetType, 'user');
  assert.ok(log.id && log.targetId && log.actorUserId);
  assert.doesNotMatch(JSON.stringify(records), /Admin123!|OtraClave2026!|NuevaClave!|base64,/);
});

test('La fecha del torneo se guarda al crear, editar e importar y se muestra en ambos paneles', async () => {
  const admin = '/admin/stores/' + storeId;
  const save = (fields) => request(admin + '/tournaments', 'PUT', { name: 'Copa con fecha', active: true, ...fields }, storeToken);
  for (const date of [null, '2027-02-29', '2026-04-31', '0000-01-01', '7/11/2026']) {
    assert.equal((await save({ date })).status, 400);
  }
  const created = await save({ date: '2028-02-29' });
  assert.equal(created.status, 201);
  const { id, date } = await created.json();
  assert.equal(date, '2028-02-29');
  assert.equal((await (await save({ id })).json()).date, date);
  assert.equal((await (await save({ id, date: '2028-03-01' })).json()).date, '2028-03-01');

  const csv = Buffer.from('Jugador,Puntos\nJugadora,3\n');
  const tom = (date) => Buffer.from('<tournament>' +
    (date === undefined ? '' : '<data><startdate>' + date + '</startdate></data>') +
    '<players><player userid="001"><firstname>Ana</firstname><lastname>Ruiz</lastname></player></players>' +
    '<pods><pod><rounds><round><matches><match outcome="5"><player userid="001"/></match></matches></round></rounds></pod></pods></tournament>');
  const upload = (file, format, date) => uploadBuffer('replace', file, { format, targetId: id, date });
  const { store: { code } } = await (await request(admin, 'GET', undefined, storeToken)).json();
  const getDate = async () => (await scores(code)).tournaments.find((t) => t.id === id).date;
  assert.equal((await upload(csv, 'csv', '2028-02-31')).status, 400);
  assert.equal(await getDate(), '2028-03-01');
  assert.equal((await upload(workbookBuffer([['Jugador', 'Puntos'], ['Jugadora', 3]], 'xlsx'), 'xlsx', '2028-03-01')).status, 201);
  assert.equal(await getDate(), '2028-03-01');
  assert.equal((await upload(csv, 'csv', '2028-03-02')).status, 201);
  assert.equal(await getDate(), '2028-03-02');
  assert.equal((await upload(tom('2028-03-03'), 'tdf')).status, 201);
  assert.equal(await getDate(), '2028-03-03');
  assert.equal((await upload(tom('2028-03-03'), 'tdf', '2028-03-04')).status, 201);
  assert.equal((await upload(tom('2028-04-31'), 'tdf')).status, 201);
  assert.equal((await upload(tom(), 'tdf')).status, 201);
  assert.equal(await getDate(), '2028-03-04');

  const panel = await request(admin, 'GET', undefined, storeToken);
  assert.equal((await panel.json()).tournaments.find((t) => t.id === id).date, '2028-03-04');
  const support = await request('/superadmin/stores/' + storeId + '/standings', 'GET', undefined, ownerToken);
  assert.equal((await support.json()).tournaments.find((t) => t.id === id).date, '2028-03-04');
  assert.equal(JSON.parse(await readFile(dbPath, 'utf8')).tournaments.find((t) => t.id === id).date, '2028-03-04');
  assert.equal((await (await save({ id, date: '' })).json()).date, '');
  assert.equal((await upload(tom('2028-03-03'), 'tdf', '')).status, 201);
  assert.equal(await getDate(), '');
});

test('La regla de cada tienda usa la clasificación de Play! Pokémon por fecha sin sumar cargas repetidas', async () => {
  const config = { mode: 'placement', tiers: [{ from: 1, to: 1, points: 5 }, { from: 2, to: 2, points: 4 },
    { from: 3, to: 3, points: 3 }, { from: 4, to: 8, points: 2 }], participationPoints: 1 };
  assert.equal((await request('/store/scoring', 'PUT', config, ownerToken)).status, 403);
  assert.equal((await request('/store/scoring', 'PUT', { ...config, participationPoints: -1 }, storeToken)).status, 400);
  const admin = '/admin/stores/' + storeId;
  const baseline = await (await request(admin, 'GET', undefined, storeToken)).json();
  const saved = await request('/store/scoring', 'PUT', config, storeToken);
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), config);
  const dates = [];
  try {
    for (const [index, format] of ['xlsx', 'csv'].entries()) {
      const creation = await request(admin + '/tournaments', 'PUT', { name: 'Fecha ' + (index + 1),
        active: true, date: '2028-07-0' + (index + 1), season: 'Liga' }, storeToken);
      assert.equal(creation.status, 201);
      const { id } = await creation.json();
      dates.push(id);
      const names = index ? ['Zoe', 'Ana', 'Jason', 'Luis', 'Lea', 'Ana M', 'Gus', 'Dani']
        : ['Jason', 'Zoe', 'Ana', 'Luis', 'Lea', 'Ana M', 'Gus', 'Dani'];
      const rows = [['Clasificación', 'Nombre', 'Historial de resultados', 'Puntos de partida'],
        ...names.map((name, i) => [i + 1, name, i ? '2/1/0 (6)' : '2/0/1 (7)', i ? 6 : 7])];
      const file = workbookBuffer(rows, format);
      assert.equal((await uploadBuffer('replace', file, { format, targetId: id })).status, 201);
      assert.equal((await uploadBuffer('accumulate', file, { format, targetId: id })).status, 400);
    }
    const view = await scores(baseline.store.code);
    assert.deepEqual(view.store.scoringConfig, config);
    const players = dates.map((id) => view.tournaments.find((t) => t.id === id).players);
    assert.deepEqual(players[0].map(({ name, points }) => [name, points]),
      [['Jason', 5], ['Zoe', 4], ['Ana', 3], ['Luis', 2], ['Lea', 2], ['Ana M', 2], ['Gus', 2], ['Dani', 2]]);
    assert.deepEqual(players.map((rows) => rows.find((p) => p.name === 'Jason').points), [5, 3]);
    const tdf = Buffer.from('<tournament><players><player userid="0042"><firstname>Eva</firstname></player>' +
      '<player userid="0099"><firstname>Zoe</firstname></player></players>' +
      '<rounds><round><matches><match outcome="1"><player1 userid="0042"/><player2 userid="0099"/></match>' +
      '</matches></round></rounds><standings><pod type="finished"><player id="0099" place="1"/>' +
      '<player id="0042" place="2"/></pod></standings></tournament>');
    assert.equal((await uploadBuffer('replace', tdf, { format: 'tdf', targetId: dates[1] })).status, 201);
    const tom = (await scores(baseline.store.code)).tournaments.find((t) => t.id === dates[1]).players;
    assert.deepEqual(tom.map(({ popId, points, wins }) => [popId, points, wins]), [['0099', 5, 0], ['0042', 4, 1]]);
    const disk = JSON.parse(await readFile(dbPath, 'utf8'));
    assert.deepEqual(disk.stores.find((s) => s.id === storeId).scoringConfig, config);
  } finally {
    assert.equal((await request('/store/scoring', 'PUT', baseline.store.scoringConfig, storeToken)).status, 200);
  }
});

test('La tienda guarda la temporada y archiva y restaura sus torneos sin perder resultados', async () => {
  const admin = '/admin/stores/' + storeId;
  const body = { name: 'Torneo histórico', active: true };
  const save = (changes) => request(admin + '/tournaments', 'PUT', { ...body, ...changes }, storeToken);
  assert.equal((await save({ season: 'X'.repeat(41) })).status, 400);
  const created = await save({});
  assert.equal(created.status, 201);
  const { id, season, archived } = await created.json();
  assert.equal(season, '');
  assert.equal(archived, false);
  const updated = await save({ id, season: ' Primavera 2027 ' });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).season, 'Primavera 2027');
  assert.equal((await (await save({ id })).json()).season, 'Primavera 2027');

  const form = new FormData();
  form.set('mode', 'replace');
  form.set('forceDuplicate', 'false');
  form.set('season', ' Verano 2027 ');
  form.set('file', new Blob(['Jugador,Puntos\nJugador histórico,15\n']), 'resultados.csv');
  assert.equal((await request('/admin/tournaments/' + id + '/import', 'POST', form, storeToken)).status, 201);
  const getTournament = async () => {
    const panel = await request(admin, 'GET', undefined, storeToken);
    assert.equal(panel.status, 200);
    return (await panel.json()).tournaments.find((t) => t.id === id);
  };
  assert.equal((await getTournament()).season, 'Verano 2027');

  const path = '/store/tournaments/' + id + '/archive';
  const archive = (changes, token = storeToken) => request(path, 'PATCH', changes, token);
  assert.equal((await archive({ archived: 'true' })).status, 400);
  assert.equal((await archive({ archived: true, season: null })).status, 400);
  assert.equal((await archive({ archived: true }, ownerToken)).status, 403);
  assert.equal((await request('/store/tournaments/ligakanto-1/archive', 'PATCH', { archived: true }, storeToken)).status, 403);
  assert.equal((await request('/store/tournaments/no-existe/archive', 'PATCH', { archived: true }, storeToken)).status, 404);
  const archivedResult = await archive({ archived: true, season: ' Temporada final ' });
  assert.equal(archivedResult.status, 200);
  assert.deepEqual(await archivedResult.json(), { ...body, id, season: 'Temporada final', archived: true, date: '', playerCount: 1 });
  assert.equal((await getTournament()).archived, true);
  const code = JSON.parse(await readFile(dbPath, 'utf8')).stores.find((store) => store.id === storeId).code;
  const historical = (await scores(code)).tournaments.find((t) => t.id === id);
  assert.equal(historical.season, 'Temporada final');
  assert.equal(historical.archived, true);
  assert.equal(historical.players[0].points, 15);

  const restored = await archive({ archived: false });
  assert.equal(restored.status, 200);
  assert.equal((await restored.json()).season, 'Temporada final');
  assert.equal((await scores(code)).tournaments.find((t) => t.id === id).archived, false);
  assert.equal((await (await archive({ archived: false, season: '   ' })).json()).season, '');
  const audit = await request('/superadmin/audit-logs', 'GET', undefined, ownerToken);
  assert.equal(audit.status, 200);
  const actions = (await audit.json()).filter(({ targetId }) => targetId === id).map(({ action }) => action);
  assert.ok(actions.includes('tournament.archive'));
  assert.ok(actions.includes('tournament.unarchive'));
});
