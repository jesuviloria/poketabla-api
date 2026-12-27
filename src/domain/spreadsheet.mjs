import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import XLSX from 'xlsx';
import { normalizeDecklist } from './decklist.mjs';
import { readTom } from './tom-parser.mjs';

const maxRows = 5000;
const utf8Bom = Buffer.from([0xef, 0xbb, 0xbf]);
const maxHeaderRows = 10;
const maxSheetRows = maxRows + maxHeaderRows + 2;
const fold = (value) => String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
const header = (value) => fold(value).replace(/[^a-z0-9]/g, '');
const playerNameKey = (name) => name.trim().toLowerCase().normalize('NFD')
  .replace(/n\u0303/g, 'ñ').replace(/\p{Diacritic}/gu, '');
const collapseSpaces = (name) => name.replace(/\s+/g, ' ');
const cellText = (value) => String(value ?? '').trim();
const fields = {
  name: ['jugador', 'nombre', 'nombredeljugador', 'nombrejugador', 'player', 'playername'],
  popId: ['popid', 'idpop', 'pop', 'playerid', 'idjugador', 'userid', 'playpokemonid'],
  firstName: ['firstname', 'nombredepila'],
  lastName: ['lastname', 'apellido'],
  category: ['categoria', 'category', 'division'],
  rank: ['clasificacion', 'posicion', 'puesto', 'rank'],
  record: ['historialderesultados', 'record'],
  points: ['puntos', 'puntostotales', 'totalpuntos', 'puntaje', 'points', 'totalpoints', 'matchpoints', 'puntosdepartida'],
  wins: ['victorias', 'ganadas', 'wins', 'w'],
  losses: ['derrotas', 'perdidas', 'losses', 'l'],
  ties: ['empates', 'empatadas', 'ties', 'draws', 't', 'd'],
  decklist: ['decklist', 'mazo', 'listademazo']
};
const statFields = ['wins', 'losses', 'ties', 'points'];

export function readPlayers(buffer, extension) {
  return readTournamentImport(buffer, extension).players;
}

export function readTournamentImport(buffer, extension) {
  if (extension === '.tdf') return readTom(buffer);
  let sheet, rows, range;
  try {
    const input = extension === '.csv' && !buffer.subarray(0, utf8Bom.length).equals(utf8Bom) && isUtf8(buffer)
      ? Buffer.concat([utf8Bom, buffer]) : buffer;
    const book = XLSX.read(input, { type: 'buffer', raw: true, sheetRows: maxSheetRows, sheets: 0 });
    sheet = book.Sheets[book.SheetNames[0]];
    range = sheet?.['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : null;
    rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '', blankrows: true });
  } catch {
    throw new Error('No se pudo leer el archivo. Usa una hoja Excel o CSV válida.');
  }
  let columns, headerIndex = -1, scanned = 0;
  for (const [index, row] of rows.entries()) {
    if (!row.some(cellText)) continue;
    const labels = row.map(header);
    const matched = Object.fromEntries(Object.entries(fields).map(([key, aliases]) =>
      [key, labels.findIndex((label) => aliases.includes(label))]));
    const hasName = matched.name >= 0 || (extension === '.csv' && matched.firstName >= 0 && matched.lastName >= 0);
    const hasPoints = matched.points >= 0 || matched.record >= 0 ||
      (extension === '.csv' && ['wins', 'losses', 'ties'].every((key) => matched[key] >= 0));
    if (hasName && hasPoints) {
      if (matched.popId < 0) matched.popId = labels.indexOf('id');
      if (matched.name >= 0) matched.firstName = matched.lastName = -1;
      columns = matched;
      headerIndex = index;
      break;
    }
    if (++scanned === maxHeaderRows) break;
  }
  if (!columns) {
    throw new Error('No se encontraron las columnas Jugador y Puntos en las primeras 10 filas con contenido.');
  }
  if (rows.length - headerIndex - 1 > maxRows || range.e.r >= maxSheetRows - 1) {
    throw new Error('El archivo admite hasta 5.000 filas de datos.');
  }
  const importedColumns = Object.values(columns).filter((column) => column >= 0);
  const start = range.s;
  const errorCell = Object.keys(sheet).find((address) => {
    if (sheet[address]?.t !== 'e') return false;
    const cell = XLSX.utils.decode_cell(address);
    return cell.r > start.r + headerIndex && importedColumns.includes(cell.c - start.c);
  });
  if (errorCell) {
    throw new Error('Revisa la celda ' + errorCell + ': contiene un error de Excel (' + (sheet[errorCell].w ?? 'valor no válido') + ').');
  }
  const players = [];
  for (let index = headerIndex + 1; index < rows.length; index++) {
    const row = rows[index];
    if (!importedColumns.some((column) => cellText(row[column]))) continue;
    const sheetRow = start.r + index;
    const value = (key, formatted = false) => {
      const column = columns[key];
      const cell = column < 0 ? undefined : sheet[XLSX.utils.encode_cell({ r: sheetRow, c: start.c + column })];
      return cellText((formatted ? cell?.w : undefined) ?? cell?.v);
    };
    const name = value('name', true) || [value('firstName', true), value('lastName', true)].filter(Boolean).join(' ');
    const player = { name, popId: value('popId', true), category: value('category', true) };
    const decklist = normalizeDecklist(value('decklist'));
    if (/^(?:\*|nota:)/i.test(player.name) && !player.popId && !decklist &&
        [...statFields, 'rank', 'record'].every((key) => !value(key))) continue;
    const rowNumber = sheetRow + 1;
    if (!player.name || player.name.length > 120 || player.popId.length > 40 || player.category.length > 60) {
      throw new Error('Revisa el nombre, POP ID y categoría de la fila ' + rowNumber + '.');
    }
    const record = value('record');
    const parts = /^(\d+)\s*([/-])\s*(\d+)\s*\2\s*(\d+)(?:\s*\((\d+)\))?$/.exec(record);
    if (record && !parts) throw new Error('Historial de resultados no válido (fila ' + rowNumber + ').');
    const recordStats = { wins: parts?.[1], losses: parts?.[3], ties: parts?.[4], points: parts?.[5] };
    for (const key of statFields) {
      const raw = value(key) || (columns[key] < 0 ? recordStats[key] : '') || '';
      if ((raw && !/^\d+$/.test(raw)) || Number(raw) > 1_000_000) {
        throw new Error('Los puntos y resultados deben ser enteros entre 0 y 1.000.000 (fila ' + rowNumber + ').');
      }
      player[key] = Number(raw);
    }
    if (columns.points < 0 && !parts?.[5]) player.points = player.wins * 3 + player.ties;
    if (player.points > 1_000_000) throw new Error('Los puntos calculados superan 1.000.000 (fila ' + rowNumber + ').');
    if (columns.rank >= 0) {
      const rank = value('rank');
      if (rank && (!/^\d+$/.test(rank) || Number(rank) < 1 || Number(rank) > maxRows)) {
        throw new Error('Posición no válida (fila ' + rowNumber + ').');
      }
      player.rank = rank ? Number(rank) : players.length + 1;
    }
    if (decklist) player.decklist = decklist;
    players.push(player);
  }
  if (!players.length) throw new Error('La hoja no contiene jugadores.');
  mergePlayers([], players, false);
  return { players };
}

function playerIndex(players) {
  const byPopId = new Map();
  const byName = new Map();
  const byCollapsedName = new Map();
  const indexName = (map, key, player) => map.set(key, map.has(key) ? null : player);
  const add = (player) => {
    if (player.popId) byPopId.set(player.popId, player);
    else {
      const key = playerNameKey(player.name);
      indexName(byName, key, player);
      indexName(byCollapsedName, collapseSpaces(key), player);
    }
  };
  const find = ({ popId, name }) => {
    if (popId) return byPopId.get(popId);
    const key = playerNameKey(name);
    return byName.has(key) ? byName.get(key) : byCollapsedName.get(collapseSpaces(key));
  };
  players.forEach(add);
  return { add, find };
}

export function mergePlayers(existing, incoming, accumulate) {
  const players = existing.map((player) => ({ ...player }));
  if (accumulate) for (const player of players) delete player.rank;
  const seen = new Set();
  const { add, find } = playerIndex(players);
  for (const row of incoming) {
    const match = find(row);
    if (match === null) throw new Error('Hay más de un jugador llamado ' + row.name + '. Incluye el POP ID.');
    if (match && (!accumulate || seen.has(match))) {
      throw new Error('Hay un jugador repetido en el archivo: ' + row.name + '.');
    }
    if (!match) {
      const { rank, ...stats } = row;
      const added = accumulate ? stats : { ...row };
      players.push(added);
      add(added);
      seen.add(added);
    } else {
      match.name = row.name;
      if (row.category) match.category = row.category;
      if (row.decklist) match.decklist = row.decklist;
      for (const key of statFields) match[key] += row[key];
      seen.add(match);
    }
  }
  return players;
}

export function resultId(player) {
  const key = player.popId ? 'id:' + player.popId : 'name:' + playerNameKey(player.name);
  return createHash('sha256').update(key).digest('hex');
}

export function replacePlayers(existing, incoming) {
  const { find } = playerIndex(existing);
  return mergePlayers([], incoming, false).map((player) => {
    const decklist = player.decklist || find(player)?.decklist;
    return decklist ? { ...player, decklist } : player;
  });
}

export function standings(players) {
  return [...players].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) ||
    b.points - a.points || b.wins - a.wins || a.name.localeCompare(b.name, 'es'))
    .map(({ rank, ...player }, index) => ({ ...player, position: rank ?? index + 1 }));
}

function workbook(sheet) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Resultados');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

export function template() {
  return workbook(XLSX.utils.aoa_to_sheet([
    ['Jugador', 'POP ID', 'Categoría', 'Victorias', 'Empates', 'Derrotas', 'Puntos'],
    ['Ana Ejemplo', '0001234', 'Máster', 2, 1, 0, 7]
  ]));
}

export function storeTemplate() {
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Jugador', 'ID Jugador', 'Puntos', 'Victorias', 'Derrotas', 'Empates', 'Decklist'],
    ['Ana Ejemplo', '0001234', 7, 2, 0, 1],
    ['Luis Ejemplo', '0005678', 3, 1, 1, 0]
  ]);
  const lastRow = 200;
  for (let row = 2; row <= lastRow; row++) {
    const cell = sheet['B' + row] ??= { t: 'z' };
    cell.z = '@';
  }
  const range = XLSX.utils.decode_range(sheet['!ref']);
  range.e.r = lastRow - 1;
  sheet['!ref'] = XLSX.utils.encode_range(range);
  return workbook(sheet);
}
