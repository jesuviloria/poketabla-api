# PokeTabla API

**PokeTabla es y seguirá siendo una aplicación de código abierto (open source), sin ánimo de lucro, creada para las comunidades y tiendas de Pokémon TCG.**

Este repositorio contiene la API de Node.js y Express para clasificaciones privadas, importaciones Excel/CSV y administración de tiendas. La [aplicación Angular](https://github.com/jesuviloria/poketabla) se desarrolla y despliega por separado.

## Desarrollo local

Necesitas Node.js 22.12+ (rama 22) o 24 y npm.

```sh
npm ci
cp .env.example .env
node --env-file=.env src/server.mjs
```

En `.env`, configura `JWT_SECRET` con un valor aleatorio de al menos 32 bytes, `OWNER_EMAIL` y `OWNER_PASSWORD` para inicializar la cuenta de superadministración. Si omites la configuración de Supabase, los datos se guardan en `data/poketabla.json` (o en el archivo indicado por `DATA_FILE`). Usa `DEMO_MODE=true` solo para pruebas locales con datos de ejemplo. Comprueba que `http://localhost:3000/api/health` responda `{"ok":true}`.

## Despliegue: Render + Supabase + Resend

1. **Supabase:** ejecuta [`supabase/schema.sql`](supabase/schema.sql) desde el SQL Editor antes de arrancar la API. Si ya tienes datos en una instalación anterior, haz un respaldo y detén las escrituras antes de actualizar el esquema.
2. **Render:** importa **este repositorio** como Blueprint desde la raíz. [`render.yaml`](render.yaml) instala las dependencias de producción, arranca la API y configura la comprobación en `/api/health`. Configura `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `JWT_SECRET`, `OWNER_EMAIL` y `OWNER_PASSWORD` como variables del servidor. No actives `DEMO_MODE` en producción. `CSC_API_KEY` es opcional.
3. **Cloudflare Pages:** conecta el repositorio del frontend y asigna `API_ORIGIN=https://<tu-backend>.onrender.com` (sin `/api`). En Render, asigna `APP_URL=https://<tu-sitio>.pages.dev` o el origen público HTTPS de tu dominio personalizado. La función de Pages reenvía `/api/*`: el navegador usa el mismo dominio para la web y la cookie de sesión. No copies secretos a Cloudflare Pages.
4. **Resend (opcional):** verifica el dominio remitente y configura `RESEND_API_KEY` y `MAIL_FROM` en Render. Los enlaces de recuperación se construyen con `APP_URL`, vencen en 30 minutos y se usan una sola vez. Sin la clave, la recuperación se tramita desde el panel de superadministración. Las plantillas HTML están en [`docs/email-templates/`](docs/email-templates/).
5. **Verifica** `/api/health` tanto en Render como en el dominio de Pages. Comprueba el inicio de sesión desde la web y que la sesión se conserve al recargar. Usa una base y secretos independientes para QA.

## Pruebas

```sh
npm test
npm audit --omit=dev --audit-level=high
```

Las pruebas no requieren Angular, una base de Supabase real ni una cuenta de Resend. GitHub Actions ejecuta las pruebas, la auditoría de dependencias y el escaneo de secretos.

## Licencia

PokeTabla es y seguirá siendo un proyecto de código abierto, sin ánimo de lucro, creado para las comunidades y tiendas de Pokémon TCG. El código se publica bajo la [licencia MIT](LICENSE); el compromiso del proyecto con la comunidad no añade restricciones a la licencia.
