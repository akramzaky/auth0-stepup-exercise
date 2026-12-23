// The "data store you control" for Bonus B. SQLite via Node's built-in node:sqlite (Node >= 22.5).
// Passwords are scrypt-hashed here; in external mode Auth0 passes the password through to be
// checked here.
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

function hashPassword(password, salt = crypto.randomBytes(16)) {
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(password, stored) {
  const [alg, saltHex, hashHex] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function openStore(dbPath = ':memory:') {
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL COLLATE NOCASE,
    name TEXT,
    password_hash TEXT NOT NULL,
    email_verified INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);

  // Profile shape returned to Auth0. Must be identical from login and get_user.
  const profile = (r) => r && { user_id: r.id, email: r.email, name: r.name, email_verified: !!r.email_verified };

  return {
    findByEmail: (email) => profile(db.prepare('SELECT * FROM users WHERE email = ?').get(email)),
    create({ email, password, name }) {
      const id = crypto.randomUUID();
      db.prepare('INSERT INTO users (id, email, name, password_hash) VALUES (?,?,?,?)').run(
        id, email, name || email.split('@')[0], hashPassword(password)
      );
      return profile(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
    },
    authenticate(email, password) {
      const r = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      // Hash a dummy when the user is unknown so timing doesn't reveal which emails exist.
      if (!r) { verifyPassword(password, hashPassword('x')); return null; }
      return verifyPassword(password, r.password_hash) ? profile(r) : null;
    },
    changePassword(email, password) {
      return db.prepare('UPDATE users SET password_hash = ? WHERE email = ?').run(hashPassword(password), email).changes > 0;
    },
    verifyEmail: (email) => db.prepare('UPDATE users SET email_verified = 1 WHERE email = ?').run(email).changes > 0,
    remove: (id) => db.prepare('DELETE FROM users WHERE id = ?').run(id).changes > 0,
    count: () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
  };
}

module.exports = { openStore, hashPassword, verifyPassword };
