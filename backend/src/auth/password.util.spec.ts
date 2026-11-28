import * as bcrypt from 'bcrypt';
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './password.util.js';

describe('password hash compatibility', () => {
  it('continues to verify versioned hashes used by current accounts', async () => {
    const hash = await hashPassword('pässword-safe');
    await expect(verifyPassword('pässword-safe', hash)).resolves.toBe(true);
    await expect(verifyPassword('wrong-password', hash)).resolves.toBe(false);
  });

  it('continues to verify legacy raw bcrypt hashes at the 72-byte boundary', async () => {
    const password = 'a'.repeat(72);
    const legacyHash = await bcrypt.hash(password, 4);
    await expect(verifyPassword(password, legacyHash)).resolves.toBe(true);
  });

  it('documents legacy bcrypt truncation for compatibility risk assessment', async () => {
    const legacyHash = await bcrypt.hash('a'.repeat(73), 4);
    await expect(verifyPassword('a'.repeat(72), legacyHash)).resolves.toBe(true);
  });
});
