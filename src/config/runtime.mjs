import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const defaultDb = fileURLToPath(new URL('../../data/poketabla.json', import.meta.url));

export function runtimeConfig({
  dbPath = process.env.DATA_FILE || defaultDb,
  supabaseUrl = process.env.SUPABASE_URL || '',
  supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  cscApiKey = process.env.CSC_API_KEY || '',
  resendApiKey = process.env.RESEND_API_KEY || '',
  mailFrom = process.env.MAIL_FROM || '',
  appUrl = process.env.APP_URL || '',
  demo = process.env.DEMO_MODE === 'true',
  ownerEmail = process.env.OWNER_EMAIL || (demo ? 'superadmin@poketabla.com' : ''),
  ownerPassword = process.env.OWNER_PASSWORD || (demo ? 'Admin123!' : ''),
  secret = process.env.JWT_SECRET || (demo ? randomBytes(32).toString('hex') : ''),
  trustProxy = Number(process.env.TRUST_PROXY_HOPS || 0)
} = {}) {
  if (Buffer.byteLength(secret) < 32) throw new Error('Configura JWT_SECRET con al menos 32 bytes.');
  if (Boolean(supabaseUrl) !== Boolean(supabaseKey)) {
    throw new Error('Configura SUPABASE_URL y SUPABASE_SECRET_KEY (o SUPABASE_SERVICE_ROLE_KEY) juntos.');
  }
  return { dbPath, supabaseUrl, supabaseKey, cscApiKey, resendApiKey, mailFrom, appUrl, demo, ownerEmail, ownerPassword, secret, trustProxy };
}
