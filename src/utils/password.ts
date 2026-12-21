import bcrypt from 'bcryptjs';
import { env } from '../config/env';

/** Hash a password with bcrypt (a random salt is made and stored inside the hash). */
export const hashPassword = (password: string): Promise<string> => bcrypt.hash(password, env.bcryptCost);

/** True when a stored hash was made with a lower cost than today's: it is upgraded the next time the person signs in. */
export const needsRehash = (hash: string | null | undefined): boolean => {
  try { return !!hash && bcrypt.getRounds(hash) < env.bcryptCost; } catch { return false; }
};
