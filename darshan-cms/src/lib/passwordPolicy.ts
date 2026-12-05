import { z } from "zod";
import type { PasswordPolicySettings } from "@/api/types";

const schema = z.object({
  min_length: z.number().int().min(8).max(128),
  require_uppercase: z.boolean(), require_lowercase: z.boolean(),
  require_number: z.boolean(), require_special: z.boolean(),
});
export const parsePasswordPolicy = (value: unknown): PasswordPolicySettings => schema.parse(value);

export function validateNewPassword(password: string, policy: PasswordPolicySettings) {
  const missing: string[] = [];
  if (password.length < policy.min_length) missing.push(`at least ${policy.min_length} characters`);
  if (policy.require_uppercase && !/[A-Z]/.test(password)) missing.push("uppercase letter");
  if (policy.require_lowercase && !/[a-z]/.test(password)) missing.push("lowercase letter");
  if (policy.require_number && !/\d/.test(password)) missing.push("number");
  if (policy.require_special && !/[^\w\s]/.test(password)) missing.push("special character");
  return { valid: missing.length === 0, message: missing.length ? `Missing: ${missing.join(", ")}` : "" };
}

export function describePasswordPolicy(policy: PasswordPolicySettings) {
  const parts = [`at least ${policy.min_length} characters`];
  if (policy.require_uppercase) parts.push("uppercase letter");
  if (policy.require_lowercase) parts.push("lowercase letter");
  if (policy.require_number) parts.push("number");
  if (policy.require_special) parts.push("special character");
  return `Must include: ${parts.join(", ")}.`;
}
