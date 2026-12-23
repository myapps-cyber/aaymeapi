import jwt from 'jsonwebtoken';
import { env } from '../config/env';

/*
 * Rotating JWT_SECRET without signing everybody out: new tokens are always signed with JWT_SECRET; a token is also accepted if it was
 * signed with JWT_SECRET_PREVIOUS (set it to the old value while rotating, remove it once the old tokens have expired: 15 minutes for
 * sign-in tokens). Only a bad SIGNATURE falls back to the old key; an expired or malformed token is refused as before.
 */
export function verifyJwt(token: string): any {
  try {
    return jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] });
  } catch (e: any) {
    if (env.jwtSecretPrevious && e?.name === 'JsonWebTokenError' && /invalid signature/i.test(String(e.message))) {
      return jwt.verify(token, env.jwtSecretPrevious, { algorithms: ['HS256'] });
    }
    throw e;
  }
}
