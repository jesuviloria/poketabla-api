import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { newCode } from '../domain/access-code.mjs';
import { recordAudit } from '../domain/audit.mjs';
import { normalizeDecklist } from '../domain/decklist.mjs';
import { activeUser, authorizedTournament, scopedStore } from '../domain/permissions.mjs';
import { applyScoringToPlayers, defaultScoring, normalizeScoring } from '../domain/scoring.mjs';
import { mergePlayers, readTournamentImport, replacePlayers, resultId, standings, storeTemplate, template } from '../domain/spreadsheet.mjs';
import { auditResults, listTournaments, tournamentInfo, userInfo } from '../domain/state-views.mjs';
import { fail, required } from '../domain/validation.mjs';
import { requireChangedPassword, storeScope, tournamentScope } from '../middlewares/auth.middleware.mjs';

const upload = multer({ limits: { fileSize: 3 * 1024 * 1024, files: 1, fields: 4 } }).single('file');
const maxImageBytes = 2 * 1024 * 1024;
const uploadImage = multer({ limits: { fileSize: maxImageBytes + 1, files: 1, fields: 0 } }).single('file');

function tournamentSeason(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length > 40) {
    throw fail(400, 'Temporada: escribe como máximo 40 caracteres.');
  }
  return value.trim();
}

function isTournamentDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function tournamentDate(value) {
  if (value === undefined || value === '' || isTournamentDate(value)) return value;
  throw fail(400, 'Fecha del torneo: introduce una fecha válida en formato AAAA-MM-DD.');
}

function sendTemplate(res, buffer) {
  res.set('Content-Disposition', 'attachment; filename="plantilla-poketabla.xlsx"')
    .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(buffer);
}

export function storeToolsRoutes(db, auth) {
  const router = Router();
  router.use(auth, requireChangedPassword);
  router.get('/template', (_req, res) => sendTemplate(res, storeTemplate()));
  router.use((req, _res, next) => {
    if (req.user.role !== 'STORE_ADMIN') throw fail(403, 'Solo el administrador de la tienda puede realizar esta acción.');
    req.store = scopedStore(req.snapshot, req.user, req.user.storeId);
    next();
  });
  router.put('/scoring', async (req, res) => {
    const config = normalizeScoring(req.body);
    await db.update((draft) => {
      const user = activeUser(draft, req.user.id, req.user.version);
      const store = scopedStore(draft, user, req.store.id);
      store.scoringConfig = config;
      recordAudit(draft, req, user, 'store.scoring.update', 'store', store.id);
    });
    res.json(config);
  });
  router.patch('/tournaments/:id/archive', tournamentScope, async (req, res) => {
    const { archived } = req.body ?? {};
    if (typeof archived !== 'boolean') throw fail(400, 'Indica si el torneo se debe archivar.');
    const season = tournamentSeason(req.body?.season);
    const result = await db.update((draft) => {
      const user = activeUser(draft, req.user.id, req.user.version);
      const tournament = authorizedTournament(draft, req.params.id, user);
      if (tournament.storeId !== req.store.id) throw fail(403, 'No tienes permiso para administrar este torneo.');
      tournament.archived = archived;
      if (season !== undefined) tournament.season = season;
      recordAudit(draft, req, user, archived ? 'tournament.archive' : 'tournament.unarchive', 'tournament', tournament.id,
        { storeId: req.store.id });
      return tournamentInfo(tournament);
    });
    res.json(result);
  });
  router.patch('/tournaments/:id/results/:playerId/decklist', tournamentScope, async (req, res) => {
    let decklist;
    try { decklist = normalizeDecklist(req.body?.decklist); }
    catch (error) { throw fail(400, error.message); }
    const result = await db.update((draft) => {
      const user = activeUser(draft, req.user.id, req.user.version);
      const tournament = authorizedTournament(draft, req.params.id, user);
      if (tournament.storeId !== req.store.id) throw fail(403, 'No tienes permiso para administrar este torneo.');
      const player = tournament.players.find((entry) => resultId(entry) === req.params.playerId);
      if (!player) throw fail(404, 'No se encontró el resultado del jugador.');
      player.decklist = decklist;
      recordAudit(draft, req, user, 'standings.decklist.update', 'tournament', tournament.id,
        { storeId: tournament.storeId, playerId: req.params.playerId, hasDecklist: Boolean(decklist) });
      return { decklist };
    });
    res.json(result);
  });
  return router;
}

async function cardImageData(buffer) {
  if (!buffer || buffer.length > maxImageBytes) throw fail(400, 'Selecciona una imagen PNG, JPG o WebP de hasta 2 MB.');
  let format;
  if (buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') format = 'png';
  else if (buffer.subarray(0, 3).toString('hex') === 'ffd8ff') format = 'jpeg';
  else if (buffer.toString('latin1', 0, 4) === 'RIFF' &&
    ['WEBPVP8 ', 'WEBPVP8L', 'WEBPVP8X'].includes(buffer.toString('latin1', 8, 16))) format = 'webp';
  else throw fail(400, 'Selecciona una imagen PNG, JPG o WebP válida.');
  try {
    const output = await sharp(buffer, { limitInputPixels: 32_000_000 }).autoOrient()
      .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).toFormat(format).toBuffer();
    return 'data:image/' + format + ';base64,' + output.toString('base64');
  } catch {
    throw fail(400, 'Selecciona una imagen PNG, JPG o WebP válida.');
  }
}

export function storeAdminRoutes(db, auth) {
  const router = Router();
  const updateStore = (req, fn) => db.update((draft) => {
    const store = scopedStore(draft, activeUser(draft, req.user.id, req.user.version), req.store.id);
    return fn(draft, store);
  });
  const ownStore = (req, _res, next) => {
    if (req.user.role !== 'STORE_ADMIN') throw fail(403, 'Solo el administrador de la tienda puede cambiar su tarjeta.');
    req.store = scopedStore(req.snapshot, req.user, req.user.storeId);
    next();
  };
  const saveCardImage = async (req, res, cardImage) => {
    await updateStore(req, (draft, store) => {
      store.cardImage = cardImage;
      const action = cardImage ? 'store.card_image.update' : 'store.card_image.delete';
      recordAudit(draft, req, req.user, action, 'store', store.id);
    });
    res.json({ cardImage });
  };

  router.use(auth, requireChangedPassword);
  router.post('/store/card-image', ownStore, async (req, res) => {
    await new Promise((resolve, reject) => uploadImage(req, res, (error) => {
      if (error) reject(fail(400, 'Selecciona una sola imagen PNG, JPG o WebP de hasta 2 MB.'));
      else resolve();
    }));
    await saveCardImage(req, res, await cardImageData(req.file?.buffer));
  });
  router.delete('/store/card-image', ownStore, (req, res) => saveCardImage(req, res, ''));
  router.get('/session', (req, res) => res.json(userInfo(req.user)));
  router.get('/stores/:id', storeScope, (req, res) => {
    res.json({ store: { cardImage: '', scoringConfig: defaultScoring(), ...req.store },
      tournaments: listTournaments(req.snapshot, req.store.id).map(tournamentInfo),
      uploads: req.snapshot.uploads.filter((entry) => entry.storeId === req.store.id).toReversed() });
  });
  router.post('/stores/:id/code', storeScope, async (req, res) => {
    const code = newCode(req.store.name);
    await updateStore(req, (_draft, store) => { store.code = code; });
    res.json({ code });
  });
  router.put('/stores/:id/tournaments', storeScope, async (req, res) => {
    const { id, active } = req.body ?? {};
    const name = required(req.body?.name, 'Nombre del torneo');
    const season = tournamentSeason(req.body?.season);
    const date = tournamentDate(req.body?.date);
    if (typeof active !== 'boolean') throw fail(400, 'Selecciona el estado del torneo.');
    const result = await updateStore(req, (draft) => {
      const t = id ? draft.tournaments.find((item) => item.id === id && item.storeId === req.store.id)
        : { id: randomUUID(), storeId: req.store.id, players: [], season: '', archived: false, date: '' };
      if (!t) throw fail(404, 'No se encontró el torneo.');
      Object.assign(t, { name, active });
      if (season !== undefined) t.season = season;
      if (date !== undefined) t.date = date;
      if (!id) draft.tournaments.push(t);
      return tournamentInfo(t);
    });
    res.status(id ? 200 : 201).json(result);
  });
  router.get('/tournaments/:id/template', tournamentScope, (_req, res) => {
    sendTemplate(res, template());
  });
  router.get('/tournaments/:id/results', (req, res) => {
    const tournament = authorizedTournament(req.snapshot, req.params.id, req.user);
    res.json(auditResults(tournament.players));
  });
  router.post('/tournaments/:id/import', tournamentScope, upload, async (req, res) => {
    const { mode, forceDuplicate } = req.body ?? {};
    if (!['replace', 'accumulate'].includes(mode)) throw fail(400, 'Selecciona un modo de carga válido.');
    const season = tournamentSeason(req.body?.season);
    const date = tournamentDate(req.body?.date);
    const extension = req.file ? extname(req.file.originalname).toLowerCase() : '';
    if (!req.file || !['.xlsx', '.xls', '.csv', '.tdf'].includes(extension)) {
      throw fail(400, 'Selecciona un archivo .xlsx, .xls, .csv o .tdf.');
    }
    const fileHash = createHash('sha256').update(req.file.buffer).digest('hex');
    const entry = await db.update((draft) => {
      const user = activeUser(draft, req.user.id, req.user.version);
      const tournament = authorizedTournament(draft, req.params.id, user);
      const { scoringConfig } = scopedStore(draft, user, tournament.storeId);
      if (scoringConfig?.mode === 'placement' && mode !== 'replace') {
        throw fail(400, 'Para asignar puntos por posición, reemplaza los resultados completos de esta fecha.');
      }
      if (mode === 'accumulate' && forceDuplicate !== 'true') {
        const previousUpload = draft.uploads.findLast((entry) =>
          entry.tournamentId === tournament.id && entry.fileHash === fileHash);
        if (previousUpload) throw Object.assign(
          fail(409, 'Este mismo archivo ya fue cargado en este torneo. Si quieres volver a sumar sus puntos, confirma la recarga.'),
          { duplicateUpload: true, previousUpload }
        );
      }
      let imported;
      try {
        imported = readTournamentImport(req.file.buffer, extension);
        let players = imported.players;
        if (scoringConfig?.mode === 'placement' && imported.standings) {
          const ranks = new Map(imported.standings.map(({ popId, place }) => [popId, place]));
          const occupied = new Set(players.map(({ popId }) => ranks.get(popId)));
          let next = 1;
          players = standings(players).map(({ position, ...player }) => {
            if (ranks.has(player.popId)) return { ...player, rank: ranks.get(player.popId) };
            while (occupied.has(next)) next++;
            return { ...player, rank: next++ };
          });
        }
        players = applyScoringToPlayers(players, scoringConfig);
        tournament.players = mode === 'replace' ? replacePlayers(tournament.players, players)
          : mergePlayers(tournament.players, players, true);
      } catch (error) { throw fail(400, error.message); }
      if (season !== undefined) tournament.season = season;
      const startDate = imported.metadata?.startDate;
      if (date !== undefined) tournament.date = date;
      else if (isTournamentDate(startDate)) tournament.date = startDate;
      const rows = imported.players.length;
      const record = { id: randomUUID(), storeId: tournament.storeId, tournamentId: tournament.id,
        filename: Buffer.from(req.file.originalname, 'latin1').toString('utf8'), fileHash, mode, rows, at: new Date().toISOString() };
      draft.uploads.push(record);
      recordAudit(draft, req, user, 'standings.upload', 'tournament', tournament.id, { storeId: tournament.storeId, mode, rows });
      return record;
    });
    res.status(201).json(entry);
  });
  return router;
}
