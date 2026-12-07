import { describe, expect, it, vi } from 'vitest';
import { loginSchema } from '@/schemas/auth';
import { validatePasswordStrength } from './password';

vi.mock('@/utils/settings', () => ({
  getPasswordPolicy: () => ({ min_length: 12, require_uppercase: true, require_lowercase: true, require_number: true, require_special: true }),
}));

describe('existing login credentials and new-password policy are separate', () => {
  it('accepts a nonempty existing credential without truncation or trimming', () => {
    const password = ' old7!Ab ';
    expect(loginSchema.parse({ email: 'existing@example.test', password }).password).toBe(password);
    expect(loginSchema.safeParse({ email: 'existing@example.test', password: '' }).success).toBe(false);
  });

  it('keeps twelve-character and character-class rules for new passwords', () => {
    expect(() => validatePasswordStrength('Aa1!abcdefg')).toThrow();
    expect(() => validatePasswordStrength('abcdefghijkl')).toThrow();
    expect(() => validatePasswordStrength('Aa1!abcdefgh')).not.toThrow();
  });
});
