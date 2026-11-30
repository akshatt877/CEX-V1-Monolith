import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';

const COOKIE_NAME = 'vaultline_token';

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET must be configured with at least 32 characters');
  }
  return secret;
}

export function assertAuthConfigured(): void {
  getJwtSecret();
}

export function setAuthCookie(res: Response, userId: string): void {
  const token = jwt.sign({}, getJwtSecret(), {
    subject: userId,
    expiresIn: '1d',
  });
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 24 * 60 * 60 * 1000,
    path: '/',
  });
}

export function clearAuthCookie(res: Response): void {
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  });
}

export function getAuthenticatedUserId(res: Response): string {
  const userId: unknown = res.locals.userId;
  if (typeof userId !== 'string') {
    throw new Error('Authenticated user is missing from request context');
  }
  return userId;
}

export function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const token: unknown = req.cookies?.[COOKIE_NAME];
  if (typeof token !== 'string') {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    const payload = jwt.verify(token, getJwtSecret());
    if (typeof payload === 'string' || typeof payload.sub !== 'string') {
      res.status(401).json({ error: 'Invalid authentication token' });
      return;
    }

    res.locals.userId = payload.sub;
    next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
      res.status(401).json({ error: 'Invalid or expired authentication token' });
      return;
    }
    console.error('Authentication configuration error:', error);
    res.status(500).json({ error: 'Authentication is not configured' });
  }
}
