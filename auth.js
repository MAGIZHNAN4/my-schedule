// Accounts: GET says who is logged in; POST signs up, logs in or logs out.
const crypto = require('crypto');
const { promisify } = require('util');
const lib = require('./_lib');

const scrypt = promisify(crypto.scrypt);
const TRY_WINDOW = 15 * 60;
const MAX_TRIES = 10;
const NO_USER_HASH = '0'.repeat(32) + ':' + '0'.repeat(128);

// Passwords are never stored, only a salted scrypt hash.
async function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const key = await scrypt(password, salt, 64);
  return `${salt}:${key.toString('hex')}`;
}

async function passwordMatches(password, stored) {
  const attempt = await hashPassword(password, stored.split(':')[0]);
  return crypto.timingSafeEqual(Buffer.from(attempt), Buffer.from(stored));
}

async function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await lib.db(
    ['DELETE FROM sched_sessions WHERE user_id = ? AND expires_at <= ?', userId, lib.now()],
    ['INSERT INTO sched_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
      lib.hashToken(token), userId, lib.now() + lib.SESSION_SECONDS],
  );
  lib.setCookie(req, res, token, lib.SESSION_SECONDS);
}

async function signUp(req, res, username, password) {
  if (!/^[A-Za-z0-9_.-]{3,30}$/.test(username)) {
    throw new lib.HttpError(400, 'Username: 3 to 30 letters, numbers, dots, dashes or underscores. No spaces.');
  }
  if (password.length < 8 || password.length > 200) {
    throw new lib.HttpError(400, 'Password must be 8 to 200 characters.');
  }
  const id = crypto.randomUUID();
  try {
    await lib.db(['INSERT INTO sched_users (id, username, password_hash) VALUES (?, ?, ?)',
      id, username, await hashPassword(password)]);
  } catch (error) {
    if (/UNIQUE constraint/i.test(error.message)) throw new lib.HttpError(409, 'That username is taken. Try another.');
    throw error;
  }
  await startSession(req, res, id);
  return { user: { username } };
}

async function logIn(req, res, username, password) {
  if (!username || !password || username.length > 30 || password.length > 200) {
    throw new lib.HttpError(401, 'Wrong username or password.');
  }
  const key = username.toLowerCase();
  const since = lib.now() - TRY_WINDOW;
  const [, , tries, found] = await lib.db(
    ['DELETE FROM sched_login_attempts WHERE at <= ?', since],
    ['INSERT INTO sched_login_attempts (username, at) VALUES (?, ?)', key, lib.now()],
    ['SELECT COUNT(*) AS n FROM sched_login_attempts WHERE username = ?', key],
    ['SELECT id, username, password_hash FROM sched_users WHERE username = ?', username],
  );
  if (tries.rows[0].n > MAX_TRIES) throw new lib.HttpError(429, 'Too many tries. Wait 15 minutes, then try again.');

  const user = found.rows[0];
  const correct = await passwordMatches(password, user ? user.password_hash : NO_USER_HASH);
  if (!user || !correct) throw new lib.HttpError(401, 'Wrong username or password.');

  await lib.db(['DELETE FROM sched_login_attempts WHERE username = ?', key]);
  await startSession(req, res, user.id);
  return { user: { username: user.username } };
}

async function logOut(req, res) {
  const token = lib.readToken(req);
  if (token) await lib.db(['DELETE FROM sched_sessions WHERE token_hash = ?', lib.hashToken(token)]);
  lib.setCookie(req, res, '', 0);
  return { ok: true };
}

module.exports = lib.route({
  async GET(req) {
    const user = await lib.requireUser(req);
    return { user: { username: user.username } };
  },
  async POST(req, res) {
    const body = await lib.readBody(req);
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (body.action === 'signup') return signUp(req, res, username, password);
    if (body.action === 'login') return logIn(req, res, username, password);
    if (body.action === 'logout') return logOut(req, res);
    throw new lib.HttpError(400, 'Unknown action.');
  },
});
