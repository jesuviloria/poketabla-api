const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => entities[char]);

const darkStyles = (scope = '') => `
  ${scope}.email-background { background-color: #0b1426 !important; color: #f1f5f9 !important; }
  ${scope}.email-card { background-color: #111c33 !important; color: #f1f5f9 !important; }
  ${scope}.email-info { background-color: #1a2947 !important; color: #f1f5f9 !important; }
  ${scope}.email-muted { color: #cbd5e1 !important; }
  ${scope}.email-link { color: #a9c8ff !important; }
  ${scope}.email-cta { background-color: #f4c430 !important; color: #0b1834 !important; }
`;

const layout = ({ title, content, url, label, after }) => `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>${title} · PokeTabla</title>
  <style>
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    @media (prefers-color-scheme: dark) {${darkStyles()}    }
    ${darkStyles('[data-ogsc] ')}
  </style>
</head>
<body class="email-background" style="margin:0;padding:0;background-color:#f1f5f9;color:#101e35;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%;">
  <table class="email-background" role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#f1f5f9">
    <tr><td align="center" style="padding:24px 12px;">
      <!--[if mso]><table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;">
        <tr><td bgcolor="#0b1834" style="padding:20px 24px;border-bottom:4px solid #f4c430;color:#ffffff;font-size:24px;font-weight:bold;">
          <span style="color:#f4c430;">&#9733;</span> PokeTabla
        </td></tr>
        <tr><td class="email-card" bgcolor="#ffffff" style="padding:24px;color:#101e35;font-size:16px;line-height:1.55;">
          <h1 style="margin:0 0 16px;font-size:25px;line-height:1.25;">${title}</h1>
${content}
          <table role="presentation" cellspacing="0" cellpadding="0" border="0">
            <tr><td class="email-cta" bgcolor="#f4c430" style="border-radius:6px;mso-padding-alt:12px 18px;">
              <a class="email-cta" href="${url}" style="display:inline-block;padding:12px 18px;color:#0b1834;font-size:16px;font-weight:bold;text-decoration:none;mso-padding-alt:0;">${label}</a>
            </td></tr>
          </table>
${after}
        </td></tr>
        <tr><td class="email-muted" align="center" style="padding:16px 12px;color:#475569;font-size:13px;line-height:1.5;">PokeTabla · Administración de torneos</td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`;

export function welcomeEmailTemplate({ name, storeName, email, temporaryPassword, loginUrl }) {
  return layout({
    title: 'Te damos la bienvenida a PokeTabla',
    url: escapeHtml(loginUrl),
    label: 'Iniciar sesión',
    content: `<p style="margin:0 0 16px;">Hola, ${escapeHtml(name)}.</p>
          <p style="margin:0 0 16px;">Tu cuenta ya está lista para administrar <strong>${escapeHtml(storeName)}</strong>.</p>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr><td class="email-info" bgcolor="#f1f5f9" style="padding:12px 16px;word-break:break-word;"><strong>Correo electrónico:</strong> ${escapeHtml(email)}</td></tr>
            <tr><td class="email-info" bgcolor="#f1f5f9" style="padding:0 16px 12px;word-break:break-word;"><strong>Contraseña temporal:</strong> <code style="white-space:pre-wrap;">${escapeHtml(temporaryPassword)}</code></td></tr>
          </table>
          <p style="margin:16px 0 20px;">Esta contraseña es temporal. PokeTabla te pedirá cambiarla al iniciar sesión por primera vez.</p>`,
    after: `<p class="email-muted" style="margin:20px 0 0;color:#475569;">Si necesitas recuperar el acceso, usa «¿Olvidaste tu contraseña?» en el inicio de sesión.</p>`
  });
}

export function passwordResetEmailTemplate({ name, resetUrl, expiresMinutes = 30 }) {
  const url = escapeHtml(resetUrl);
  return layout({
    title: 'Restablece tu contraseña',
    url,
    label: 'Restablecer contraseña',
    content: `<p style="margin:0 0 16px;">Hola, ${escapeHtml(name)}.</p>
          <p style="margin:0 0 20px;">Recibimos una solicitud para restablecer tu contraseña de PokeTabla. Este enlace vence en <strong>${escapeHtml(expiresMinutes)} minutos</strong> y solo se puede usar una vez.</p>`,
    after: `<p class="email-muted" style="margin:20px 0 0;color:#475569;font-size:14px;word-break:break-all;">Si el botón no funciona, abre este enlace:<br>
            <a class="email-link" href="${url}" style="color:#0b1834;text-decoration:underline;">${url}</a>
          </p>
          <p class="email-muted" style="margin:16px 0 0;color:#475569;">Si no solicitaste este cambio, ignora este correo.</p>`
  });
}
