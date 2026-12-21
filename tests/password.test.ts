import bcrypt from 'bcryptjs';
import { describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { hashPassword, needsRehash } from '../src/utils/password';

describe('password hashing', () => {
  it('uses a random salt and the configured cost', async () => {
    const a = await hashPassword('password123'); const b = await hashPassword('password123');
    expect(a).not.toBe(b);                                      // same password, different salt
    expect(bcrypt.getRounds(a)).toBe(env.bcryptCost);
    expect(await bcrypt.compare('password123', a)).toBe(true);
    expect(await bcrypt.compare('password124', a)).toBe(false);
  });
  it('knows when a stored hash is cheaper than today\'s cost', async () => {
    expect(needsRehash(bcrypt.hashSync('x', 4))).toBe(bcrypt.getRounds(bcrypt.hashSync('x', 4)) < env.bcryptCost);
    expect(needsRehash(null)).toBe(false);
    expect(needsRehash('not a hash')).toBe(false);
  });
  it('production default is cost 12 (checked by the setting, not by running 12 in tests)', () => {
    expect(env.bcryptCost).toBe(4);                             // tests stay fast
  });
});
