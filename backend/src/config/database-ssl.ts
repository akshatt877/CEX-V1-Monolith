export function shouldUseDatabaseSsl(
  connectionString: string,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  let hostname = '';
  let sslmode: string | null = null;

  try {
    const url = new URL(connectionString);
    hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    sslmode = url.searchParams.get('sslmode')?.toLowerCase() ?? null;
  } catch {
    const modeMatch = /(?:\?|&)sslmode=([^&]+)/i.exec(connectionString);
    sslmode = modeMatch?.[1]?.toLowerCase() ?? null;
    const hostMatch = /@([^/@?#]+)(?::\d+)?(?:[/?]|$)/.exec(connectionString);
    hostname = hostMatch?.[1]?.toLowerCase() ?? '';
  }

  if (sslmode === 'disable') return false;
  if (
    sslmode === 'require' ||
    sslmode === 'verify-ca' ||
    sslmode === 'verify-full'
  ) {
    return true;
  }

  const privateHost =
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname.endsWith('.railway.internal') ||
    hostname.endsWith('.internal');

  if (privateHost) return false;
  return nodeEnv === 'production';
}
