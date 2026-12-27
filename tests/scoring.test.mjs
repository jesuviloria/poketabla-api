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
    { ...inputs[0], points: 1 }, { rank: 1, points: 5 }
  ]);
  assert.equal(applyScoringToPlayers(inputs, defaultScoring()), inputs);
  assert.deepEqual(applyScoringToPlayers([], config), []);
  assert.throws(() => normalizeScoring({ ...config, tiers: [{ from: 1, to: 3, points: 5 }, { from: 3, to: 5, points: 2 }] }), /solapar/);
});

test('Sin clasificación oficial ordena por puntos, victorias, empates y nombre, reservando los puestos oficiales', () => {
  const players = [
    { name: 'Zoe', points: 6, wins: 2, ties: 0 },
    { name: 'Ana', points: 6, wins: 2, ties: 0, rank: 0 },
    { name: 'Luis', points: 6, wins: 2, ties: 1 },
    { name: 'Tania', points: 6, wins: 3, ties: 0 },
    { name: 'Jason', points: 7, wins: 1, ties: 0 },
    { name: 'Eva', points: 3, wins: 1, ties: 0, rank: 2 }
  ];
  const config = normalizeScoring({ mode: 'placement', participationPoints: 1, tiers: [
    { from: 1, to: 1, points: 5 }, { from: 2, to: 2, points: 4 }, { from: 3, to: 3, points: 3 }
  ] });
  assert.deepEqual(applyScoringToPlayers(players, config).map(({ rank, points }) => [rank, points]),
    [[6, 1], [5, 1], [4, 1], [3, 3], [1, 5], [2, 4]]);
  assert.equal(players[4].points, 7);
});

test('Completa estadísticas vacías desde el historial y conserva los ceros explícitos', () => {
  const csv = 'Nombre,Historial de resultados,Puntos,Victorias,Derrotas,Empates\n' +
    'Jason,2/1/1 (8),,,,\nAna,2-1-1,0,0,0,0\nEva,2-1-1,,,,\nLuis,,,,,';
  assert.deepEqual(readPlayers(Buffer.from(csv), '.csv').map(({ points, wins, losses, ties }) => [points, wins, losses, ties]),
    [[8, 2, 1, 1], [0, 0, 0, 0], [7, 2, 1, 1], [0, 0, 0, 0]]);
});

test('Lee registros con barras o guiones y rechaza clasificaciones o registros inválidos', () => {
  const read = (row) => readPlayers(Buffer.from('Puesto,Nombre,Historial de resultados\n' + row), '.csv');
  assert.deepEqual(read('3,Jason,2/0/1 (8)\n4,Ana,2-1-0\n,Eva,1-0-0').map(({ rank, wins, losses, ties, points }) =>
    [rank, wins, losses, ties, points]), [[3, 2, 0, 1, 8], [4, 2, 1, 0, 6], [undefined, 1, 0, 0, 3]]);
  assert.throws(() => read('0,Jason,2/0/1'), /Posición no válida/);
  assert.throws(() => read('1,Jason,2/0'), /Historial de resultados no válido/);
});
