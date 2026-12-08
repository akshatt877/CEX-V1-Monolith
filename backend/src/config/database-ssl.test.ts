import { describe, expect, it } from 'vitest';
import { shouldUseDatabaseSsl } from './database-ssl.js';

describe('shouldUseDatabaseSsl', () => {
  it('does not force SSL on Railway private networking', () => {
    expect(
      shouldUseDatabaseSsl(
        'postgresql://postgres:pw@postgres.railway.internal:5432/railway',
        'production',
      ),
    ).toBe(false);
  });

  it('uses SSL for a public Railway proxy in production', () => {
    expect(
      shouldUseDatabaseSsl(
        'postgresql://postgres:pw@roundhouse.proxy.rlwy.net:1234/railway',
        'production',
      ),
    ).toBe(true);
  });

  it('honors explicit sslmode', () => {
    expect(
      shouldUseDatabaseSsl(
        'postgresql://postgres:pw@db.example.com:5432/railway?sslmode=disable',
        'production',
      ),
    ).toBe(false);
    expect(
      shouldUseDatabaseSsl(
        'postgresql://postgres:pw@localhost:5432/railway?sslmode=require',
        'development',
      ),
    ).toBe(true);
  });

  it('does not force SSL for localhost', () => {
    expect(
      shouldUseDatabaseSsl(
        'postgresql://postgres:pw@127.0.0.1:5432/railway',
        'production',
      ),
    ).toBe(false);
  });
});
