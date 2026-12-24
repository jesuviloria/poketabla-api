import bcrypt from 'bcryptjs';

export function seedOwner(email, password, id = 'owner') {
  if (!email?.trim() || typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72) {
    throw new Error('Configure OWNER_EMAIL y OWNER_PASSWORD (8 caracteres como mínimo, 72 bytes como máximo).');
  }
  return {
    id, name: 'Administrador general', email: email.trim().toLowerCase(),
    hash: bcrypt.hashSync(password, 12), role: 'SUPER_ADMIN', active: true, version: 0
  };
}

export function seed(demo, email, password) {
  const users = [seedOwner(email, password)];
  const db = { users, stores: [], tournaments: [], uploads: [] };
  if (!demo) return db;
  const demos = [
    ['pokecenter', 'PokeCenter Bogotá', 'Bogotá', 'PIKA2026', ['Liga Semanal Estándar', 'Copa Primavera 2026'], 9],
    ['ligakanto', 'Liga Kanto Medellín', 'Medellín', 'CHAR2026', ['Liga Kanto Estándar'], 7],
    ['arenajohto', 'Arena Johto Cali', 'Cali', 'MEW2026', ['Copa Arena Johto'], 6]
  ];
  const names = ['Isabella Rojas', 'Santiago Torres', 'Mariana Vélez', 'Mateo Salazar', 'Valentina Ruiz',
    'Nicolás Gómez', 'Lucía Herrera', 'Gabriel Romero', 'Sofía Martínez'];
  const demoHash = bcrypt.hashSync('Tienda123!', 12);
  demos.forEach(([id, name, city, code, titles, count], storeIndex) => {
    db.stores.push({ id, name, city, code, active: true });
    users.push({ id: id + '-admin', name: 'Administración · ' + name, email: 'admin@' + id + '.com',
      hash: demoHash, role: 'STORE_ADMIN', storeId: id, active: true, version: 0 });
    titles.forEach((title, index) => {
      const players = Array.from({ length: count }, (_, i) => {
        const wins = Math.max(0, 5 - i);
        const ties = i % 2;
        return { name: names[(i + storeIndex + index) % names.length],
          popId: String(2084100 + storeIndex * 100 + (i + index) % names.length), category: i % 3 ? 'Máster' : 'Sénior',
          wins, ties, losses: 5 - wins - ties, points: wins * 3 + ties };
      });
      db.tournaments.push({ id: id + '-' + (index + 1), storeId: id, name: title, active: true, date: '', players });
    });
  });
  return db;
}
