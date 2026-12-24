import assert from 'node:assert/strict';
import { test } from 'node:test';
import XLSX from 'xlsx';
import { readPlayers, readTournamentImport, replacePlayers } from '../src/domain/spreadsheet.mjs';
import { readTom } from '../src/domain/tom-parser.mjs';

const players = `<players>
  <player userid="001" decklist=" 4 Pikachu "><firstname>Ana</firstname><lastname>Muñoz</lastname></player>
  <player userid="002"><firstname>Luis</firstname><lastname>Pérez</lastname><decklist><![CDATA[ 4 Mew
3 Rare Candy ]]></decklist></player>
  <player userid="003"><firstname>Eva</firstname><lastname>Ruiz</lastname></player>
</players>`;
const match = (outcome, first = '001', second = '002') => `<match outcome="${outcome}"><player1 userid="${first}"/><player2 userid="${second}"/></match>`;
const rounds = (...matches) => '<pods><pod><rounds><round><matches>' + matches.join('') + '</matches></round></rounds></pod></pods>';
const tournament = (...parts) => Buffer.from('<tournament>' + parts.join('') + '</tournament>');

test('TOM lee jugadores, posiciones, metadatos y suma victorias, derrotas, empates y byes', () => {
  const buffer = tournament('<data><name>Copa TOM</name><startdate>2026-11-07</startdate></data>', players,
    rounds(match(1), match(2), match(3), match(5, '003', ''), match(0)),
    '<standings><pod category="Masters" type="finished"><player id="002" place="1"/></pod></standings>');
  const result = readTom(buffer);
  assert.deepEqual(result.metadata, { name: 'Copa TOM', startDate: '2026-11-07' });
  assert.deepEqual(readTournamentImport(buffer, '.tdf'), result);
  assert.deepEqual(result.standings, [{ popId: '002', category: 'Masters', place: 1 }]);
  assert.deepEqual(result.players, [
    { name: 'Ana Muñoz', popId: '001', category: '', wins: 1, losses: 1, ties: 1, points: 4, decklist: '4 Pikachu' },
    { name: 'Luis Pérez', popId: '002', category: 'Masters', wins: 1, losses: 1, ties: 1, points: 4, decklist: '4 Mew\n3 Rare Candy' },
    { name: 'Eva Ruiz', popId: '003', category: '', wins: 1, losses: 0, ties: 0, points: 3 }
  ]);
  const utf16 = Buffer.from('\uFEFF' + buffer.toString(), 'utf16le');
  assert.deepEqual(readPlayers(utf16, '.tdf'), result.players);
});

test('TOM rechaza documentos incorrectos y archivos sin resultados', () => {
  assert.throws(() => readTom(tournament()), /no contiene jugadores/);
  assert.throws(() => readTom(tournament(players, rounds(match(0)))), /no contiene partidas con resultados/);
  assert.throws(() => readTom(tournament(players, rounds(match(1, '999')))), /jugadores no válidos/);
  assert.throws(() => readTom(Buffer.from('<tournament><players>')), /archivo TOM/);
  assert.throws(() => readTom(Buffer.from('<!DOCTYPE tournament><tournament/>')), /archivo TOM/);
});

test('TOM reconoce el jugador único con <player> para un bye', () => {
  const rows = readTom(tournament(players, rounds('<match outcome="5"><player userid="003"/></match>'))).players;
  assert.deepEqual(rows.map(({ wins, losses, points }) => [wins, losses, points]), [[0, 0, 0], [0, 0, 0], [1, 0, 3]]);
});

test('TOM registra las derrotas individuales y dobles sin asignar puntos', () => {
  const rows = readTom(tournament(players, rounds(
    '<match outcome="8"><player userid="001"/></match>', match(8, '002', ''), match(10, '001', '003')
  ))).players;
  assert.deepEqual(rows.map(({ wins, losses, ties, points }) => [wins, losses, ties, points]),
    [[0, 2, 0, 0], [0, 1, 0, 0], [0, 1, 0, 0]]);
  assert.throws(() => readTom(tournament(players, rounds(match(10, '001', '')))), /jugadores no válidos/);
});

test('Reemplazar conserva la decklist sin POP ID pese a espacios distintos, salvo coincidencias ambiguas', () => {
  const player = { name: 'Ana   López', popId: '', decklist: '4 Pikachu' };
  const incoming = [{ name: 'ana López', popId: '', points: 9 }];
  assert.deepEqual(replacePlayers([player], incoming), [{ ...incoming[0], decklist: '4 Pikachu' }]);
  assert.deepEqual(replacePlayers([{ ...player, popId: '001' }], incoming), incoming);
  assert.deepEqual(replacePlayers([player, { ...player, name: 'Ana  López', decklist: '' }], incoming), incoming);
  assert.deepEqual(replacePlayers([player], [{ ...incoming[0], decklist: '3 Mew' }]),
    [{ ...incoming[0], decklist: '3 Mew' }]);
});

test('CSV TOM y Excel admiten los encabezados alternativos y conservan saltos de línea', () => {
  const csv = Buffer.from('First Name,Last Name,Player ID,Wins,Losses,Draws,Lista de mazo\nAna,Muñoz,001,2,1,1," 4 Pikachu\n3 Mew "\n');
  assert.deepEqual(readPlayers(csv, '.csv'), [
    { name: 'Ana Muñoz', popId: '001', category: '', wins: 2, losses: 1, ties: 1, points: 7, decklist: '4 Pikachu\n3 Mew' }
  ]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['Jugador', 'Puntos', 'Mazo'], ['Eva', 3, ' 4 Mew '], ['Ana', 0, '  ']
  ]), 'Resultados');
  assert.deepEqual(readPlayers(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), '.xlsx')
    .map(({ decklist }) => decklist), ['4 Mew', undefined]);
  assert.throws(() => readPlayers(Buffer.from('Jugador,Puntos,Decklist\nEva,3,' + 'x'.repeat(10_001)), '.csv'), /10.000/);
});
