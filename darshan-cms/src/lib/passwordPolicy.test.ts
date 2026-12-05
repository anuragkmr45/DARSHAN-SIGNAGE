import { describe, expect, it } from "vitest";
import { parsePasswordPolicy, validateNewPassword, describePasswordPolicy } from "./passwordPolicy";
const policy = { min_length: 12, require_uppercase: true, require_lowercase: true, require_number: true, require_special: true };
describe("effective new-account password policy", () => {
  it("rejects eight characters and accepts twelve with server-compatible punctuation", () => {
    expect(validateNewPassword("Abcdef1!", policy).valid).toBe(false);
    expect(validateNewPassword("Abcdefghij1-", policy).valid).toBe(true);
    expect(describePasswordPolicy(policy)).toContain("12 characters");
  });
  it("honors configured optional classes instead of hardcoding defaults", () => {
    const relaxed = { ...policy, min_length: 16, require_uppercase: false, require_number: false, require_special: false };
    expect(validateNewPassword("lowercaseonlylong", relaxed).valid).toBe(true);
    expect(describePasswordPolicy(relaxed)).not.toContain("uppercase");
  });
  it("rejects unknown or malformed policy instead of guessing", () => {
    expect(() => parsePasswordPolicy({})).toThrow();
    expect(() => parsePasswordPolicy({ ...policy, min_length: 0 })).toThrow();
  });
});
