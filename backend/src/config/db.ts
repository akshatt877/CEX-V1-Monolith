
import { setDefaultResultOrder } from 'node:dns';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';
import { shouldUseDatabaseSsl } from './database-ssl.js';

setDefaultResultOrder('verbatim');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load root .env (local development only).
dotenv.config({
    path: path.resolve(__dirname, '../../../.env'),
});

const { Pool } = pg;

const connectionString = process.env.DATABASE_URL?.trim();

if (!connectionString) {
    throw new Error(
        '[DATABASE] DATABASE_URL is missing. Reference the Postgres plugin on every Railway service (CEX-API, CEX-Engine, and CEX-DB-Worker).',
    );
}

// Railway private hosts do not speak TLS. Public URLs and sslmode=require do.
const useSsl = shouldUseDatabaseSsl(connectionString);

const poolMax = Number(process.env.DB_POOL_MAX || 5);

if (!Number.isInteger(poolMax) || poolMax < 2 || poolMax > 50) {
    throw new Error(
        '[DATABASE] DB_POOL_MAX must be between 2 and 50; workers need a connection for their advisory lock and another for queries.',
    );
}

export const dbPool = new Pool({
    connectionString,

    ...(useSsl
        ? {
            ssl: {
                rejectUnauthorized:
                    process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false',
            },
        }
        : {}),

    // Connection pool configuration.
    max: poolMax,
    min: 0,

    // Release idle connections.
    idleTimeoutMillis: 30000,

    // Maximum time to establish a connection.
    connectionTimeoutMillis: 10000,

    // TCP keepalive.
    keepAlive: true,

    // Identify this application in PostgreSQL.
    application_name: 'CEX-Backend',
});

// Verify database connectivity before accepting traffic.
export async function verifyDatabaseConnection(): Promise<void> {
    const client = await dbPool.connect();

    try {
        await client.query('SELECT 1');
        console.log('[DATABASE] PostgreSQL connection verified successfully.');
    } finally {
        client.release();
    }
}

// Monitor unexpected errors on idle pool connections.
dbPool.on('error', (error) => {
    console.error(
        '[DATABASE] Unexpected error on an idle pool connection:',
        error
    );
});

// Pool monitoring.
dbPool.on('connect', () => {
    console.log('[DATABASE] New PostgreSQL connection established.');
});

dbPool.on('remove', () => {
    console.log('[DATABASE] PostgreSQL connection removed from pool.');
});
