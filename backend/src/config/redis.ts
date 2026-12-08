
import { setDefaultResultOrder } from 'node:dns';
import { Redis } from 'ioredis';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

setDefaultResultOrder('verbatim');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load root .env (local development only).
dotenv.config({
    path: path.resolve(__dirname, '../../../.env'),
});

const isProduction = process.env.NODE_ENV === 'production';
const configuredRedisUrl = process.env.REDIS_URL?.trim();

if (!configuredRedisUrl && isProduction) {
    throw new Error(
        '[REDIS] REDIS_URL is missing in production. Reference the Redis plugin on every Railway service (CEX-API, CEX-Engine, and CEX-DB-Worker).',
    );
}

const redisUrl = configuredRedisUrl || 'redis://127.0.0.1:6379';
const useTls = redisUrl.startsWith('rediss://');

if (
    isProduction &&
    !redisUrl.startsWith('redis://') &&
    !redisUrl.startsWith('rediss://')
) {
    throw new Error('[REDIS] Invalid REDIS_URL protocol.');
}

export const redisClient = new Redis(redisUrl, {
    // Connection reliability.
    connectTimeout: 10000,
    keepAlive: 10000,

    // Railway private DNS is IPv6. family 0 allows both address families.
    family: 0,

    // Retry failed requests while Redis reconnects.
    maxRetriesPerRequest: null,

    // Wait until Redis is ready before processing commands.
    enableReadyCheck: true,

    // TLS configuration for rediss:// URLs.
    ...(useTls
        ? {
            tls: {
                rejectUnauthorized:
                    process.env.REDIS_TLS_REJECT_UNAUTHORIZED !== 'false',
            },
        }
        : {}),

    // Reconnection strategy.
    retryStrategy(times: number) {
        const delay = Math.min(times * 100, 2000);

        console.warn(
            `[REDIS] Reconnecting attempt ${times} in ${delay}ms.`
        );

        return delay;
    },
});

// Redis connection lifecycle events.
redisClient.on('connect', () => {
    console.log('[REDIS] TCP connection established.');
});

redisClient.on('ready', () => {
    console.log('[REDIS] Redis is ready to accept commands.');
});

redisClient.on('reconnecting', (delay: number) => {
    console.warn(`[REDIS] Reconnecting in ${delay}ms.`);
});

redisClient.on('error', (error: Error) => {
    console.error('[REDIS] Connection error:', error.message);
});

redisClient.on('close', () => {
    console.warn('[REDIS] Connection closed.');
});

// Explicit Redis connectivity verification.
export async function verifyRedisConnection(): Promise<void> {
    if (redisClient.status !== 'ready') {
        await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => {
                cleanup();
                reject(new Error('[REDIS] Connection readiness timed out.'));
            }, 15000);

            const onReady = () => {
                cleanup();
                resolve();
            };

            const cleanup = () => {
                clearTimeout(timeout);
                redisClient.off('ready', onReady);
            };

            redisClient.once('ready', onReady);

            // Handle an already-ready connection.
            if (redisClient.status === 'ready') {
                onReady();
            }
        });
    }

    const response = await redisClient.ping();

    if (response !== 'PONG') {
        throw new Error('[REDIS] Redis health verification failed.');
    }

    console.log('[REDIS] Connection verified successfully.');
}
