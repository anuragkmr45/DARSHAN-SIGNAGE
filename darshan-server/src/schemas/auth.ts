import { z } from 'zod';

export const loginSchema = z.object({
  email: z.string().email('Invalid email address'),
  // Authenticate the existing credential. Creation/reset policy belongs to
  // those write paths and may differ from the policy used by an older account.
  password: z.string().min(1, 'Enter your existing password'),
});

export type LoginRequest = z.infer<typeof loginSchema>;

export const loginResponseSchema = z.object({
  token: z.string(),
  user: z.object({
    id: z.string().uuid(),
    email: z.string().email(),
    first_name: z.string().optional(),
    last_name: z.string().optional(),
    role: z.string().nullable(),
    role_id: z.string().uuid(),
  }),
  expiresAt: z.string().datetime(),
});

export type LoginResponse = z.infer<typeof loginResponseSchema>;

export const meResponseSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  role: z.string().nullable(),
  role_id: z.string().uuid(),
  department_id: z.string().uuid().optional(),
  is_active: z.boolean(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});

export type MeResponse = z.infer<typeof meResponseSchema>;
