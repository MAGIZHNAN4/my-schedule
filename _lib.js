// Shared server code. Files that start with "_" are not public web addresses.
const crypto = require('crypto');

const SESSION_SECONDS = 60 * 60 * 24 * 30; // stay logged in for 30 days

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const SCHEMA = [
  [`CREATE TABLE IF NOT EXISTS sched_users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`],
  [`CREATE TABLE IF NOT EXISTS sched_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL)`],
  [`CREATE TABLE IF NOT EXISTS sched_login_attempts (
      username TEXT NOT NULL,
      at INTEGER NOT NULL)`],
  [`CREATE TABLE IF NOT EXISTS sched_items (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      date TEXT,
      weekday INTEGER,
      start_time TEXT,
      end_time TEXT,
      notes TEXT NOT NULL DEFAULT '',
      done INTEGER NOT NULL DEFAULT 0,
      yearly INTEGER NOT NULL DEFAULT 0,
      topics TEXT NOT NULL DEFAULT '[]')`],
  [`CREATE INDEX IF NOT EXISTS sched_items_user ON sched_items (user_id)`],
];

function toArg(value) {
  if (value === null || value === undefined) return { type: 'null' };
  if (Number.isInteger(value)) return { type: 'integer', value: String(value) };
  return { type: 'text', value: String(value) };
}

function fromCell(cell) {
  if (cell.type === 'null') return null;
  if (cell.type === 'integer') return Number(cell.value);
  return cell.value;
}

// Sends statements ([sql, ...values]) to Turso over HTTPS. No npm packages needed.
async function pipeline(statements) {
  const url = (process.env.TURSO_DATABASE_URL || '').trim();
  const token = (process.env.TURSO_AUTH_TOKEN || '').trim();
  if (!url || !token) {
    throw new HttpError(500, 'Database not set up: add TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Vercel, then redeploy.');
  }
  const endpoint = url.replace(/^libsql:\/\//, 'https://').replace(/\/+$/, '') + '/v2/pipeline';
  const requests = statements.map(([sql, ...values]) => ({ type: 'execute', stmt: { sql, args: values.map(toArg) } }));
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests: [...requests, { type: 'close' }] }),
  });
  if (response.status === 401) {
    throw new HttpError(500, 'The database rejected the token. Check TURSO_AUTH_TOKEN in Vercel, then redeploy.');
  }
  if (!response.ok) throw new Error(`Turso replied ${response.status}: ${await response.text()}`);
  const { results } = await response.json();
  const failed = results.find((r) => r.type === 'error');
  if (failed) throw new Error(`Turso error: ${failed.error.message}`);
  return results.slice(0, statements.length).map(({ response: { result } }) => ({
    changes: result.affected_row_count,
    rows: result.rows.map((row) => Object.fromEntries(result.cols.map((col, i) => [col.name, fromCell(row[i])]))),
  }));
}

// Creates the tables the first time the server runs.
let schemaReady = null;
async function db(...statements) {
  if (!schemaReady) {
    schemaReady = pipeline(SCHEMA).catch((error) => { schemaReady = null; throw error; });
  }
  await schemaReady;
  return pipeline(statements);
}

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
const now = () => Math.floor(Date.now() / 1000);

function readToken(req) {
  const match = /(?:^|;\s*)session=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie || '');
  return match ? match[1] : null;
}

function setCookie(req, res, value, maxAge) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `session=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`);
}

async function requireUser(req) {
  const token = readToken(req);
  if (token) {
    const [found] = await db([
      `SELECT u.id, u.username FROM sched_sessions s JOIN sched_users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
      hashToken(token), now(),
    ]);
    if (found.rows[0]) return found.rows[0];
  }
  throw new HttpError(401, 'Please log in.');
}

async function readBody(req) {
  try {
    let body = req.body; // already parsed by Vercel
    if (body === undefined) {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 100000) throw new Error('too large');
        chunks.push(chunk);
      }
      body = Buffer.concat(chunks).toString('utf8');
    }
    if (typeof body === 'string') body = JSON.parse(body);
    return body && typeof body === 'object' ? body : {};
  } catch {
    throw new HttpError(400, 'The request could not be read.');
  }
}

function route(handlers) {
  return async function handler(req, res) {
    const send = (status, payload) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(payload));
    };
    try {
      const handle = handlers[req.method];
      if (!handle) throw new HttpError(405, 'Method not allowed.');
      // Other websites cannot send this header without permission, which blocks forged requests.
      if (req.method !== 'GET' && !String(req.headers['content-type'] || '').startsWith('application/json')) {
        throw new HttpError(415, 'Send JSON.');
      }
      send(200, await handle(req, res));
    } catch (error) {
      if (error instanceof HttpError) return send(error.status, { error: error.message });
      console.error(error); // visible in the Vercel logs
      send(500, { error: 'Something went wrong on the server. Try again.' });
    }
  };
}

module.exports = { HttpError, SESSION_SECONDS, db, hashToken, now, readToken, setCookie, requireUser, readBody, route };
