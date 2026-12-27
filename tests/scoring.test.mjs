import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyScoringToPlayers, defaultScoring, normalizeScoring } from '../src/domain/scoring.mjs';
import { readPlayers } from '../src/domain/spreadsheet.mjs';

test('Conserva la posición, datos del jugador y usa participación fuera de los tramos', () => {
  const config = normalizeScoring({ mode: 'placement', participationPoints: 1, tiers: [
    { from: 4, to: 8, points: 2 }, { from: 1, to: 1, points: 5 }
  ] });
  const inputs = [{ rank: 9, points: 6, wins: 2, popId: '009', decklist: '4 Mew' }, { points: 9 }];
  assert.deepEqual(applyScoringToPlayers(inputs, config), [
    { ...inputs[0], points: 1 }, { rank: 2, points: 1 }
  ]);
  assert.equal(applyScoringToPlayers(inputs, defaultScoring()), inputs);
  assert.deepEqual(applyScoringToPlayers([], config), []);
  assert.throws(() => normalizeScoring({ ...config, tiers: [{ from: 1, to: 3, points: 5 }, { from: 3, to: 5, points: 2 }] }), /solapar/);
});

test('Lee registros con barras o guiones y rechaza clasificaciones o registros inválidos', () => {
  const read = (row) => readPlayers(Buffer.from('Puesto,Nombre,Historial de resultados\n' + row), '.csv');
  assert.deepEqual(read('3,Jason,2/0/1 (8)\n4,Ana,2-1-0').map(({ rank, wins, losses, ties, points }) =>
    [rank, wins, losses, ties, points]), [[3, 2, 0, 1, 8], [4, 2, 1, 0, 6]]);
  assert.throws(() => read('0,Jason,2/0/1'), /Posición no válida/);
  assert.throws(() => read('1,Jason,2/0'), /Historial de resultados no válido/);
});
