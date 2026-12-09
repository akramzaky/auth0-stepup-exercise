// node user-store/seed.js demo@example.com 'S0me-long-passw0rd!' ["Display Name"]
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { openStore } = require('./store');
const [email, password, name] = process.argv.slice(2);
if (!email || !password) { console.error('usage: node user-store/seed.js <email> <password> [name]'); process.exit(1); }
const store = openStore(process.env.USER_STORE_DB || path.join(__dirname, 'users.db'));
if (store.findByEmail(email)) { console.log('already exists:', email); process.exit(0); }
console.log('created', store.create({ email, password, name }));
