import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.mjs';

export async function startServer() {
  const port = Number(process.env.PORT || 3000);
  try {
    const app = await createApp();
    console.log('Almacén de PokeTabla: ' + app.locals.storageEngine);
    app.listen(port, '0.0.0.0', () => console.log('PokeTabla disponible en http://localhost:' + port));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await startServer();
