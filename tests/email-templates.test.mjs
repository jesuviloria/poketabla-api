import assert from 'node:assert/strict';
import { test } from 'node:test';
import { passwordResetEmailTemplate, welcomeEmailTemplate } from '../src/services/email-templates.mjs';

function assertDarkMode(html) {
  assert.match(html, /<meta name="color-scheme" content="light dark">/);
  assert.match(html, /<meta name="supported-color-schemes" content="light dark">/);
  assert.match(html, /:root \{ color-scheme: light dark; supported-color-schemes: light dark; \}/);
  const media = html.match(/@media \(prefers-color-scheme: dark\) \{([\s\S]+?)\n    \}/)?.[1];
  assert.ok(media);
  assert.match(media, /\.email-background \{ background-color: #0b1426 !important; color: #f1f5f9 !important;/);
  assert.match(media, /\.email-card \{ background-color: #111c33 !important; color: #f1f5f9 !important;/);
  assert.match(media, /\.email-info \{ background-color: #1a2947 !important;/);
  assert.match(media, /\.email-muted \{ color: #cbd5e1 !important;/);
  assert.match(media, /\.email-cta \{ background-color: #f4c430 !important; color: #0b1834 !important;/);
  assert.match(html, /\[data-ogsc\] \.email-card/);
  assert.match(html, /<body class="email-background"/);
  assert.match(html, /<td class="email-card" bgcolor="#ffffff"/);
  assert.match(html, /<a class="email-cta" href=/);
}

test('La bienvenida muestra los datos de acceso y escapa el contenido y el enlace', () => {
  const html = welcomeEmailTemplate({
    name: 'Ana <Rojas>', storeName: 'Pika & Co.', email: "ana'o@example.test",
    temporaryPassword: '<Temporal & "prueba">',
    loginUrl: 'https://poketabla.example.test/login?next="/admin"&origen=correo'
  });
  assert.match(html, /Hola, Ana &lt;Rojas&gt;/);
  assert.ok(!html.includes('<Rojas>'));
  assert.match(html, /<strong>Pika &amp; Co\.<\/strong>/);
  assert.match(html, /ana&#39;o@example\.test/);
  assert.ok(html.includes('href="https://poketabla.example.test/login?next=&quot;/admin&quot;&amp;origen=correo"'));
  assert.match(html, /Iniciar sesión/);
  assert.match(html, /Contraseña temporal:<\/strong> <code[^>]+>&lt;Temporal &amp; &quot;prueba&quot;&gt;<\/code>/);
  assert.match(html, /te pedirá cambiarla al iniciar sesión por primera vez/);
  assert.match(html, /¿Olvidaste tu contraseña\?/);
  assertDarkMode(html);
  assert.match(html, /<td class="email-info" bgcolor="#f1f5f9"/);
});

test('La recuperación escapa el saludo y la URL del botón y del enlace alternativo', () => {
  const resetUrl = 'https://poketabla.example.test/restablecer-contrasena?token=ejemplo&origen=correo';
  const html = passwordResetEmailTemplate({ name: '<invitado>', resetUrl, expiresMinutes: 15 });
  const encodedUrl = resetUrl.replace('&', '&amp;');
  assert.match(html, /Hola, &lt;invitado&gt;/);
  assert.ok(!html.includes('<invitado>'));
  assert.equal(html.split('href="' + encodedUrl + '"').length - 1, 2);
  assert.ok(html.includes('>' + encodedUrl + '</a>'));
  assert.match(html, /15 minutos/);
  assert.match(html, /Si no solicitaste este cambio, ignora este correo\./);
  assert.match(passwordResetEmailTemplate({ name: 'Ana', resetUrl }), /30 minutos/);
  assertDarkMode(html);
  assert.match(html, /<a class="email-link" href=/);
});
