import 'dotenv/config';
import path from 'path';
import { createApp } from './app';
import { createDatabase } from './db';
import { seedDatabase } from './seed';

const PORT = Number(process.env.PORT || 4000);
const DB_PATH = path.resolve(process.cwd(), process.env.DB_PATH || './data/dairy.db');

const db = createDatabase(DB_PATH);
const seedRes = seedDatabase(db, { reset: false });
if (seedRes.seeded) {
  console.log('Seeded initial dairy delivery dataset.');
}

const app = createApp(db);
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Morning Dairy backend listening on http://localhost:${PORT}`);
  console.log(`Admin Web Panel available at http://localhost:${PORT}/admin`);
});
