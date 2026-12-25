/**
 * Talking to PostgreSQL through its own client tools (psql, pg_dump, pg_restore), so a backup or a
 * restore needs Node and those tools and nothing else: no install, no build.
 *
 *   DATABASE_URL          which server and database
 *   PG_BIN_DIR            optional: the folder the tools are in, when they are not on the PATH
 *   BACKUP_PG_CONTAINER   optional: a Docker container that runs the PostgreSQL server; the tools are
 *                         then run inside it, so their version always matches the server's
 */
import { spawn } from 'node:child_process';
import path from 'node:path';

/** A failure that is explained to the person in plain words; anything else is a bug and shows its stack. */
export class BackupError extends Error {}

/** The marker psql prints after each statement, so the reader knows where an answer ends. */
const END = '--end-of-answer--';

export function connectionFrom(databaseUrl) {
  if (!databaseUrl) throw new BackupError('DATABASE_URL is required');
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new BackupError('DATABASE_URL is not a valid address');
  }
  if (!/^postgres(ql)?:$/.test(url.protocol)) {
    throw new BackupError('DATABASE_URL must be a postgres:// address');
  }
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!database) throw new BackupError('DATABASE_URL must name a database');
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port || '5432',
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    sslmode: url.searchParams.get('sslmode') ?? '',
    database,
  };
}

export class Postgres {
  constructor(connection, { container, binDir } = {}) {
    this.connection = connection;
    this.container = container;
    this.binDir = binDir;
  }

  static fromEnv(env = process.env) {
    return new Postgres(connectionFrom(env.DATABASE_URL), {
      container: env.BACKUP_PG_CONTAINER || undefined,
      binDir: env.PG_BIN_DIR || undefined,
    });
  }

  /** The same server, another database. */
  on(database) {
    return new Postgres(
      { ...this.connection, database },
      { container: this.container, binDir: this.binDir },
    );
  }

  /** Start one of the client tools. The password travels in the environment, never on a command line. */
  spawn(tool, args) {
    const c = this.connection;
    const pgEnv = {
      PGHOST: this.container ? '127.0.0.1' : c.host,
      PGPORT: this.container ? '5432' : c.port,
      PGUSER: c.user,
      PGPASSWORD: c.password,
      PGDATABASE: c.database,
      PGCONNECT_TIMEOUT: '10',
      PGAPPNAME: 'retail-os-backup',
      ...(c.sslmode && !this.container ? { PGSSLMODE: c.sslmode } : {}),
    };
    const env = { ...process.env, ...pgEnv };
    const stdio = ['pipe', 'pipe', 'pipe'];
    if (this.container) {
      const names = Object.keys(pgEnv).flatMap((name) => ['-e', name]);
      return spawn('docker', ['exec', '-i', ...names, this.container, tool, ...args], {
        env,
        stdio,
      });
    }
    return spawn(this.binDir ? path.join(this.binDir, tool) : tool, args, { env, stdio });
  }

  /** Run a tool to its end. `input` is a readable stream; `onData` receives the output. */
  async run(tool, args, { input, onData } = {}) {
    const child = this.spawn(tool, args);
    const done = finished(child, tool);
    if (onData) child.stdout.on('data', onData);
    else child.stdout.resume();
    // A tool that stops early closes its input; its exit code and message say why, not this error.
    child.stdin.on('error', () => {});
    if (input) {
      input.on('error', (error) => {
        child.kill();
        done.catch(() => {});
        child.emit('error', error);
      });
      input.pipe(child.stdin);
    } else {
      child.stdin.end();
    }
    await done;
  }

  async output(tool, args) {
    const chunks = [];
    await this.run(tool, args, { onData: (chunk) => chunks.push(chunk) });
    return Buffer.concat(chunks).toString('utf8');
  }

  /** The major version of a client tool, for example 18. */
  async toolVersion(tool) {
    const text = await this.output(tool, ['--version']);
    const major = /(\d+)(?:\.\d+)?/.exec(text)?.[1];
    if (!major) throw new BackupError(`Could not read the version of ${tool}: ${text.trim()}`);
    return Number(major);
  }

  async session() {
    const session = new Session(this);
    await session.query('select 1 as ok');
    return session;
  }

  /** Open a session, use it, close it whatever happens. */
  async withSession(use) {
    const session = await this.session();
    try {
      return await use(session);
    } finally {
      await session.close();
    }
  }
}

/** Resolves when the tool ends well; otherwise rejects with what the tool said. */
export function finished(child, tool) {
  let complaint = '';
  child.stderr.on('data', (d) => {
    complaint = (complaint + d).slice(-4000);
  });
  return new Promise((resolve, reject) => {
    child.on('error', (error) => {
      reject(
        error.code === 'ENOENT'
          ? new BackupError(
              `"${error.path ?? tool}" was not found. Install the PostgreSQL client tools, or set PG_BIN_DIR or BACKUP_PG_CONTAINER (see docs/backup-and-restore.md)`,
            )
          : error,
      );
    });
    child.on('close', (code, signal) => {
      if (code === 0) resolve();
      else {
        const why = complaint.trim() || (signal ? `stopped by ${signal}` : `exit code ${code}`);
        reject(new BackupError(`${tool} failed: ${why}`));
      }
    });
  });
}

/** One psql process kept open, so several statements share a transaction (and so a snapshot). */
class Session {
  constructor(postgres) {
    this.child = postgres.spawn('psql', [
      '--no-psqlrc',
      '--no-password',
      '--quiet',
      '--tuples-only',
      '--no-align',
      '--set=ON_ERROR_STOP=1',
    ]);
    this.buffer = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (text) => {
      this.buffer += text;
      this.deliver();
    });
    this.child.stdin.on('error', () => {});
    this.done = finished(this.child, 'psql');
    this.done.then(
      () => this.waiting?.reject(new BackupError('psql ended before it answered')),
      (error) => this.waiting?.reject(error),
    );
  }

  deliver() {
    const at = this.buffer.indexOf(`${END}\n`);
    if (at < 0 || !this.waiting) return;
    const text = this.buffer.slice(0, at);
    this.buffer = this.buffer.slice(at + END.length + 1);
    const { resolve } = this.waiting;
    this.waiting = undefined;
    resolve(text);
  }

  /** Run statements that return nothing we need. */
  async exec(statements) {
    await this.send(statements);
  }

  /** Run one query and return its rows as objects (numbers beyond 2^53 must be cast to text). */
  async query(select) {
    const text = await this.send(
      `select coalesce(json_agg(r), '[]'::json)::text from (${select}) r`,
    );
    return JSON.parse(text);
  }

  send(statement) {
    if (this.child.exitCode !== null) return this.done.then(() => '');
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject };
      this.child.stdin.write(`${statement};\n\\echo ${END}\n`);
    });
  }

  async close() {
    this.child.stdin.end();
    await this.done.catch(() => {});
  }
}

/** Quote a name for use in SQL. */
export const ident = (name) => `"${String(name).replaceAll('"', '""')}"`;
/** Quote a text value for use in SQL (`standard_conforming_strings` is on by default). */
export const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
