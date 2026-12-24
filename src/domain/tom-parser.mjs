import { SaxesParser } from 'saxes';
import { normalizeDecklist } from './decklist.mjs';

export function readTom(buffer) {
  const players = new Map();
  const matches = [];
  const standings = new Map();
  const metadata = {};
  const stack = [];
  let root;
  let player;
  let match;
  const parser = new SaxesParser();
  const invalid = () => new Error('No se pudo leer el archivo. Usa un archivo TOM (.tdf) válido.');
  parser.on('error', () => { throw invalid(); });
  parser.on('doctype', () => { throw invalid(); });
  parser.on('opentag', ({ name, attributes }) => {
    const parent = stack.at(-1);
    if (!parent) root = name;
    if (stack.length >= 64) throw invalid();
    const node = { name, attributes, text: '' };
    if (name === 'player' && parent?.name === 'players' && stack.length === 2) {
      player = { popId: (attributes.userid ?? '').trim(), category: (attributes.category ?? '').trim(),
        decklist: attributes.decklist ?? '', first: '', last: '' };
    } else if (name === 'match' && parent?.name === 'matches' && stack.some((item) => item.name === 'round')) {
      match = { outcome: attributes.outcome, first: '', second: '' };
    } else if (match && parent?.name === 'match') {
      if (name === 'player1' || (name === 'player' && ['5', '8'].includes(match.outcome))) {
        match.first = (attributes.userid ?? '').trim();
      } else if (name === 'player2') {
        match.second = (attributes.userid ?? '').trim();
      }
    } else if (name === 'player' && parent?.name === 'pod' && parent.attributes.type === 'finished' &&
        stack.some((item) => item.name === 'standings')) {
      const id = (attributes.id ?? attributes.userid ?? '').trim();
      const place = Number(attributes.place);
      if (id && Number.isSafeInteger(place) && place > 0) {
        standings.set(id, { popId: id, place, category: (parent.attributes.category ?? '').trim() });
      }
    }
    stack.push(node);
  });
  const appendText = (text) => { if (stack.length) stack.at(-1).text += text; };
  parser.on('text', appendText);
  parser.on('cdata', appendText);
  parser.on('closetag', () => {
    const { name, text } = stack.pop();
    const parent = stack.at(-1)?.name;
    if (player && parent === 'player') {
      if (name === 'firstname') player.first = text.trim();
      if (name === 'lastname') player.last = text.trim();
      if (name === 'decklist') player.decklist = text;
    } else if (player && name === 'player' && parent === 'players') {
      const { popId, first, last, category, decklist } = player;
      const fullName = [first, last].filter(Boolean).join(' ');
      if (!fullName || fullName.length > 120 || !popId || popId.length > 40 || category.length > 60 || players.has(popId)) {
        throw new Error('Revisa los nombres, categorías e ID de jugador del archivo TOM. Cada ID debe ser único.');
      }
      const row = { name: fullName, popId, category, wins: 0, losses: 0, ties: 0, points: 0 };
      const list = normalizeDecklist(decklist);
      if (list) row.decklist = list;
      players.set(popId, row);
      if (players.size > 5_000) throw new Error('El archivo admite hasta 5.000 jugadores.');
      player = undefined;
    } else if (match && name === 'match') {
      matches.push(match);
      match = undefined;
    } else if (parent === 'data' && stack.length === 2) {
      if (name === 'name') metadata.name = text.trim();
      if (name === 'startdate') metadata.startDate = text.trim();
    }
  });
  let xml;
  try {
    const encoding = buffer[0] === 0xff && buffer[1] === 0xfe ? 'utf-16le' :
      buffer[0] === 0xfe && buffer[1] === 0xff ? 'utf-16be' : 'utf-8';
    xml = new TextDecoder(encoding, { fatal: true }).decode(buffer);
  } catch {
    throw invalid();
  }
  parser.write(xml).close();
  if (root !== 'tournament') throw invalid();
  if (!players.size) throw new Error('El archivo TOM no contiene jugadores.');

  let completed = 0;
  for (const { outcome, first, second } of matches) {
    if (!outcome || outcome === '0') continue;
    if (!['1', '2', '3', '5', '8', '10'].includes(outcome)) throw new Error('El archivo TOM contiene un resultado de partida no compatible.');
    const a = players.get(first);
    const b = players.get(second);
    const singlePlayer = outcome === '5' || outcome === '8';
    if (!a || (!singlePlayer && (!b || a === b))) throw new Error('El archivo TOM contiene una partida con jugadores no válidos.');
    completed++;
    if (outcome === '1' || outcome === '5') a.wins++;
    else if (outcome === '3') a.ties++;
    else a.losses++;
    if (!singlePlayer) {
      if (outcome === '2') b.wins++;
      else if (outcome === '3') b.ties++;
      else b.losses++;
    }
  }
  if (!completed) throw new Error('El archivo TOM no contiene partidas con resultados.');
  for (const [id, row] of players) {
    const category = standings.get(id)?.category;
    if (!row.category && category?.length <= 60) row.category = category;
    row.points = row.wins * 3 + row.ties;
  }
  return { players: [...players.values()], metadata, standings: [...standings.values()] };
}
