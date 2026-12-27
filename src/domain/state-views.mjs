import { resultId, standings } from './spreadsheet.mjs';
import { defaultScoring } from './scoring.mjs';

export const tournamentInfo = ({ id, name, active, players, season = '', archived = false, date = '' }) => ({
  id, name, active, season, archived, date, playerCount: players.length
});
export const userInfo = ({ id, name, email, role, storeId, active, mustChangePassword, passwordResetRequestedAt }) => ({
  id, name, email, role, storeId, active, mustChangePassword: Boolean(mustChangePassword),
  passwordResetRequestedAt: passwordResetRequestedAt ?? null
});

export const storeById = (data, id) => data.stores.find((store) => store.id === id);
export const listTournaments = (data, storeId) => data.tournaments.filter((t) => t.storeId === storeId);
export const directoryStore = (data, { id, name, city, country, countryCode, state, stateCode, place, cardImage = '' }) => ({
  id, name, city, country, countryCode, state, stateCode, place, cardImage,
  tournamentCount: listTournaments(data, id).filter((t) => t.active).length
});
export const auditResults = (players) => standings(players).map((player) => ({
  ...player, id: resultId(player), decklist: player.decklist ?? ''
}));

export const viewStore = (data, store, includeInactive) => ({
  store: { ...directoryStore(data, store), scoringConfig: store.scoringConfig ?? defaultScoring() },
  tournaments: listTournaments(data, store.id).filter((t) => includeInactive || t.active)
    .map((t) => ({ ...tournamentInfo(t), players: includeInactive ? auditResults(t.players) :
      standings(t.players).map(({ decklist, ...player }) => player) }))
});
