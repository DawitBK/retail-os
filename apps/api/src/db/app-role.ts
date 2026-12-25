import { fileURLToPath } from 'node:url';
import { parseEnv } from '@retail/kit';
import pg from 'pg';
import { z } from 'zod';

/** What the application only ever adds to. The triggers refuse changes too; this is the second lock. */
const ADD_ONLY = ['journal_lines', 'inventory_movements', 'audit_log', 'period_closes'];

/**
 * Create, or bring up to date, the database role the API should run as. The owner of the tables can
 * switch the guards off; this role cannot: it may read, add and change rows, but it owns nothing,
 * deletes nothing, and may not change the add-only tables. Migrations keep using the owner.
 * Safe to repeat, and to be repeated after a migration that adds a table.
 */
export async function grantAppRole(
  ownerUrl: string,
  role: string,
  password: string,
): Promise<void> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  const name = client.escapeIdentifier(role);
  try {
    await client.query('begin');
    const { rows } = await client.query<{ rolsuper: boolean; self: boolean; owns: boolean }>(
      `select rolsuper, rolname = current_user as self,
              exists (select 1 from pg_class c where c.relowner = r.oid
                        and c.relnamespace = 'public'::regnamespace) as owns
         from pg_roles r where rolname = $1`,
      [role],
    );
    const found = rows[0];
    if (found && (found.rolsuper || found.self || found.owns)) {
      throw new Error(
        `"${role}" is a superuser, owns the tables or is the role you are connected as. Choose another name for the application's role`,
      );
    }
    await client.query(
      `${found ? 'alter' : 'create'} role ${name} login password ${client.escapeLiteral(password)}`,
    );
    await client.query(`
      grant usage on schema public to ${name};
      revoke all on all tables in schema public from ${name};
      grant select, insert, update on all tables in schema public to ${name};
      revoke update on ${ADD_ONLY.join(', ')} from ${name};
      grant usage, select on all sequences in schema public to ${name};
      alter default privileges in schema public grant select, insert, update on tables to ${name};
      alter default privileges in schema public grant usage, select on sequences to ${name};
    `);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const env = parseEnv(
    z.object({
      DATABASE_URL: z.string().min(1),
      APP_DB_ROLE: z
        .string()
        .regex(/^[a-z_][a-z0-9_]{0,62}$/, 'must be a plain lower-case name')
        .default('retail_app'),
      APP_DB_PASSWORD: z.string().min(16, 'must be at least 16 characters'),
    }),
  );
  await grantAppRole(env.DATABASE_URL, env.APP_DB_ROLE, env.APP_DB_PASSWORD);
  process.stdout.write(
    `The API can now run as "${env.APP_DB_ROLE}": use it in the API's DATABASE_URL\n`,
  );
}
