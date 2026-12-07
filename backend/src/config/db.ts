import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load the root .env file here too so dbPool can see the string
dotenv.config({ path: path.resolve(__dirname, '../../../.env') }); // 1st .. indicates go outside src 2nd indicates go outside src 3rd indicates go outside backend and then u will gate env


const {Pool} = pg;

const connectionString = process.env.DATABASE_URL;

if(!connectionString){
    console.error("CRITICAL ERROR : DATABASE_URL environment variable is missing ");
    process.exit(1);
}

const useSsl = !connectionString.includes('sslmode=disable');

export const dbPool = new Pool({
    connectionString,
    ...(useSsl
        ? {
            ssl: {
                rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false',
            },
        }
        : {}),
    max:10,
    idleTimeoutMillis:30000,
    connectionTimeoutMillis: 30000,
})
dbPool.on('error',(err) => {
    console.error("Unexpected database error on an idle pool connection",err);
})