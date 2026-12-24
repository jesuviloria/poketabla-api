import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/app.mjs';
import { resetTokenHash } from '../src/domain/password-reset.mjs';
import { passwordResetEmailTemplate, welcomeEmailTemplate } from '../src/services/email-templates.mjs';

test('Resend entrega un enlace de recuperación sin revelar cuentas ni errores de envío', { timeout: 10_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'poketabla-email-test-'));
  const dbPath = join(dir, 'state.json');
  const appUrl = 'https://poketabla.example.test';
  const mailFrom = 'PokeTabla <cuentas@example.test>';
  const resendApiKey = 'mock-resend-key';
  const app = await createApp({ dbPath, demo: true, supabaseUrl: '', supabaseKey: '', appUrl, mailFrom, resendApiKey });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');

  const request = (path, data) => fetch('http://127.0.0.1:' + server.address().port + '/api' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  });
  const originalFetch = globalThis.fetch;
  const delivery = Promise.withResolvers();
  const deliveryFailure = Promise.withResolvers();
  const deliveries = [];
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (url !== 'https://api.resend.com/emails') return originalFetch(url, options);
    deliveries.push(options);
    if (deliveries.length === 1) {
      delivery.resolve(options);
      return Promise.resolve(new Response('{}', { status: 200 }));
    }
    return Promise.resolve(new Response('Error privado del proveedor', { status: 503 }));
  });
  t.mock.method(console, 'error', (message) => deliveryFailure.resolve(message));

  const email = 'admin@pokecenter.com';
  const generic = { message: 'Si el correo está registrado, recibirás un enlace para restablecer tu contraseña.' };
  for (const address of ['no-existe@example.test', 'superadmin@poketabla.com', '', email.toUpperCase()]) {
    const result = await request('/forgot-password', { email: address });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), generic);
  }
  const sent = await delivery.promise;
  assert.equal(sent.method, 'POST');
  assert.equal(sent.headers.Authorization, 'Bearer ' + resendApiKey);
  const mail = JSON.parse(sent.body);
  assert.equal(mail.from, mailFrom);
  assert.deepEqual(mail.to, [email]);
  assert.equal(mail.subject, 'Restablece tu contraseña de PokeTabla');
  const url = new URL(mail.text.split('\n\n')[1]);
  assert.equal(url.origin, appUrl);
  assert.equal(url.pathname, '/restablecer-contrasena');
  assert.ok(mail.html.includes(url.href));
  assert.match(mail.text, /30 minutos/);
  const token = url.searchParams.get('token');
  assert.match(token, /^[a-f0-9]{64}$/);
  const snapshot = await readFile(dbPath, 'utf8');
  assert.ok(!snapshot.includes(token));
  const { users, auditLogs } = JSON.parse(snapshot);
  const recipient = users.find((user) => user.email === email);
  assert.equal(mail.html, passwordResetEmailTemplate({ name: recipient.name, resetUrl: url.href }));
  assert.equal(recipient.passwordResetTokenHash, resetTokenHash(token));
  assert.equal(recipient.passwordResetRequestedAt, undefined);
  assert.ok(Date.parse(recipient.passwordResetExpiresAt) > Date.now() + 29 * 60_000);
  assert.deepEqual(auditLogs.map(({ action, targetId }) => [action, targetId]), [['auth.password_reset_email', recipient.id]]);
  const newPassword = 'Recuperación de prueba';
  assert.equal((await request('/reset-password', { token, newPassword })).status, 200);
  assert.equal((await request('/reset-password', { token, newPassword })).status, 400);
  assert.equal((await request('/login', { email, password: newPassword })).status, 200);

  const failed = await request('/forgot-password', { email });
  assert.equal(failed.status, 200);
  assert.deepEqual(await failed.json(), generic);
  assert.equal(await deliveryFailure.promise, 'No se pudo completar el envío del correo de recuperación.');
  assert.equal(deliveries.length, 2);
  assert.equal(JSON.parse(await readFile(dbPath, 'utf8')).auditLogs
    .filter(({ action }) => action === 'auth.password_reset_email').length, 1);
});

test('Crear un administrador informa si Resend aceptó el correo sin perder la cuenta si falla', { timeout: 10_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'poketabla-welcome-test-'));
  const dbPath = join(dir, 'state.json');
  const appUrl = 'https://poketabla.example.test';
  const app = await createApp({ dbPath, demo: true, supabaseUrl: '', supabaseKey: '', appUrl, resendApiKey: 'mock-resend-key' });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');

  const request = (path, body, token) => fetch('http://127.0.0.1:' + server.address().port + '/api' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: JSON.stringify(body)
  });
  const login = await request('/login', { email: 'superadmin@poketabla.com', password: 'Admin123!' });
  assert.equal(login.status, 200);
  const token = login.headers.get('set-cookie')?.match(/^poketabla_session=([^;]+)/)?.[1];
  assert.ok(token);

  const originalFetch = globalThis.fetch;
  const deliveries = [];
  const errors = [];
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (url !== 'https://api.resend.com/emails') return originalFetch(url, options);
    deliveries.push(options);
    return Promise.resolve(deliveries.length === 1
      ? new Response(null, { status: 200 })
      : new Response('Error privado del proveedor', { status: 403 }));
  });
  t.mock.method(console, 'error', (message) => errors.push(message));

  const account = { name: 'Ana & Co.', email: 'ana@example.test', password: '<Temporal & "prueba">', storeId: 'pokecenter' };
  const created = await request('/superadmin/users', account, token);
  assert.equal(created.status, 201);
  const user = await created.json();
  assert.equal(user.mustChangePassword, true);
  assert.equal(user.email, account.email);
  assert.deepEqual(user.welcomeEmail, { sent: true });
  assert.ok(!JSON.stringify(user).includes(account.password));
  const { body } = deliveries[0];
  const mail = JSON.parse(body);
  assert.deepEqual(mail.to, [account.email]);
  assert.equal(mail.subject, 'Te damos la bienvenida a PokeTabla');
  assert.equal(mail.html, welcomeEmailTemplate({
    name: account.name, storeName: 'PokeCenter Bogotá', email: account.email,
    temporaryPassword: account.password, loginUrl: appUrl + '/login'
  }));
  assert.ok(mail.text.includes(appUrl + '/login'));
  assert.ok(mail.text.includes('Contraseña temporal: ' + account.password));
  assert.ok(mail.html.includes('&lt;Temporal &amp; &quot;prueba&quot;&gt;'));
  assert.ok(!mail.html.includes(account.password));
  assert.match(mail.html, /te pedirá cambiarla al iniciar sesión por primera vez/);

  const rejected = await request('/superadmin/users', { ...account, email: 'admin-fallido@example.test' }, token);
  assert.equal(rejected.status, 201);
  const rejectedUser = await rejected.json();
  assert.equal(rejectedUser.welcomeEmail.sent, false);
  assert.match(rejectedUser.welcomeEmail.reason, /HTTP 403/);
  assert.doesNotMatch(rejectedUser.welcomeEmail.reason, /Error privado del proveedor/);
  assert.deepEqual(errors, ['No se pudo enviar el correo de bienvenida.']);
  const state = await readFile(dbPath, 'utf8');
  assert.ok(!state.includes(JSON.stringify(account.password)));
  const { users } = JSON.parse(state);
  assert.ok(users.some(({ id }) => id === user.id));
  assert.ok(users.some(({ id }) => id === rejectedUser.id));

  const store = await request('/superadmin/stores', { name: 'Tienda inactiva', city: 'Pereira', active: false }, token);
  assert.equal(store.status, 201);
  const inactiveAccount = { ...account, email: 'admin-inactivo@example.test', storeId: (await store.json()).id };
  const inactive = await request('/superadmin/users', inactiveAccount, token);
  assert.equal(inactive.status, 201);
  assert.deepEqual((await inactive.json()).welcomeEmail, { sent: false, reason: 'La tienda está inactiva.' });
  assert.equal((await request('/login', { email: inactiveAccount.email, password: inactiveAccount.password })).status, 403);
  assert.equal(deliveries.length, 2);
});
