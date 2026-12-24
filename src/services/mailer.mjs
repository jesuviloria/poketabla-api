import { passwordResetEmailTemplate, welcomeEmailTemplate } from './email-templates.mjs';

export class ResendError extends Error {
  constructor(status) {
    super('Resend no aceptó el correo.');
    this.status = status;
  }
}

export function createMailer({ resendApiKey, mailFrom, appUrl }) {
  if (!resendApiKey) return {};
  const base = URL.parse(appUrl);
  if (!base || !['https:', 'http:'].includes(base.protocol) || base.username || base.password) {
    throw new Error('Configura APP_URL con la URL pública de PokeTabla para enviar correos de recuperación.');
  }

  const send = async (email, subject, text, html) => {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + resendApiKey, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        from: mailFrom || 'PokeTabla <onboarding@resend.dev>',
        to: [email],
        subject, text, html
      })
    });
    if (!response.ok) throw new ResendError(response.status);
  };

  return {
    sendPasswordReset({ email, name, token }) {
      const url = new URL('/restablecer-contrasena', base);
      url.searchParams.set('token', token);
      const resetUrl = url.href;
      const text = `Hola, ${name}. Recibimos una solicitud para restablecer tu contraseña de PokeTabla.\n\n${resetUrl}\n\n`
        + 'Este enlace vence en 30 minutos y solo se puede usar una vez.\nSi no solicitaste este cambio, ignora este correo.';
      return send(email, 'Restablece tu contraseña de PokeTabla', text, passwordResetEmailTemplate({ name, resetUrl }));
    },
    sendWelcomeEmail({ email, name, storeName, temporaryPassword }) {
      const loginUrl = new URL('/login', base).href;
      const text = `Hola, ${name}. Te damos la bienvenida a PokeTabla. Ya puedes administrar ${storeName}.\n\n`
        + `Correo electrónico: ${email}\nContraseña temporal: ${temporaryPassword}\n\n`
        + 'Esta contraseña es temporal. PokeTabla te pedirá cambiarla al iniciar sesión por primera vez.\n\n'
        + `Inicia sesión: ${loginUrl}\n\n`
        + 'Si necesitas recuperar el acceso, usa «¿Olvidaste tu contraseña?» en el inicio de sesión.';
      return send(email, 'Te damos la bienvenida a PokeTabla', text,
        welcomeEmailTemplate({ email, name, storeName, temporaryPassword, loginUrl }));
    }
  };
}
