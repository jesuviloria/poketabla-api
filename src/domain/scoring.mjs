import { fail } from './validation.mjs';

export const defaultScoring = () => ({ mode: 'standard', tiers: [], participationPoints: 0 });
const integer = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;

export function normalizeScoring(value) {
  if (value?.mode === 'standard') return defaultScoring();
  if (value?.mode !== 'placement' || !Array.isArray(value.tiers) || value.tiers.length > 100 ||
      !integer(value.participationPoints, 0, 1_000_000)) {
    throw fail(400, 'Revisa el sistema de puntos y los puntos por participar.');
  }
  const tiers = value.tiers.map((tier) => {
    if (!integer(tier?.from, 1, 5_000) || !integer(tier.to, tier.from, 5_000) ||
        !integer(tier.points, 0, 1_000_000)) {
      throw fail(400, 'Cada tramo necesita posiciones válidas y puntos enteros no negativos.');
    }
    const { from, to, points } = tier;
    return { from, to, points };
  }).sort((a, b) => a.from - b.from);
  if (tiers.some((tier, i) => i && tier.from <= tiers[i - 1].to)) {
    throw fail(400, 'Los tramos de posiciones no se pueden solapar.');
  }
  return { mode: 'placement', tiers, participationPoints: value.participationPoints };
}

export function applyScoringToPlayers(players, config = defaultScoring()) {
  if (config.mode !== 'placement') return players;
  const hasRank = ({ rank }) => Number.isInteger(rank) && rank > 0;
  const occupied = new Set(players.filter(hasRank).map(({ rank }) => rank));
  const unranked = players.map((player, index) => ({ player, index })).filter(({ player }) => !hasRank(player))
    .sort(({ player: a }, { player: b }) =>
      b.points - a.points || b.wins - a.wins || b.ties - a.ties || a.name.localeCompare(b.name, 'es'));
  const assigned = new Map();
  let next = 1;
  for (const { index } of unranked) {
    while (occupied.has(next)) next++;
    assigned.set(index, next++);
  }
  return players.map((player, index) => {
    const rank = assigned.get(index) ?? player.rank;
    const tier = config.tiers.find(({ from, to }) => from <= rank && rank <= to);
    return { ...player, rank, points: tier?.points ?? config.participationPoints };
  });
}
