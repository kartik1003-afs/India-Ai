import 'dotenv/config';
import { getDb } from './db.js';

const db = getDb();
db.seedDemoUsers();
console.log(
  `Seeded Twiggy DB: ${db.restaurants.length} restaurants, ${db.dishes.length} dishes, ${db.usersById.size} users.`
);
