import { beforeEach, describe, expect, it, vi } from "vitest";
const request = vi.hoisted(() => vi.fn());
vi.mock("../apiClient", () => ({ apiClient: { request } }));
import { usersApi } from "./users";
describe("chosen-password reset API contract", () => {
  beforeEach(() => request.mockReset());
  it("rejects a missing or empty chosen password without requesting a generated credential", () => {
    expect(() => usersApi.resetPassword("target", { new_password: "" })).toThrow("explicit new password");
    expect(() => usersApi.resetPassword("target", undefined as never)).toThrow("explicit new password");
    expect(request).not.toHaveBeenCalled();
  });
  it("sends only the explicit new_password and scopes policy read to the target", () => {
    usersApi.resetPassword("target", { new_password: "SyntheticPassword123!", confirm_password: "unused" } as never);
    expect(request).toHaveBeenCalledWith({ path: "/users/target/reset-password", method: "POST", body: { new_password: "SyntheticPassword123!" } });
    usersApi.passwordPolicy(undefined, "target");
    expect(request).toHaveBeenLastCalledWith({ path: "/users/password-policy", method: "GET", signal: undefined, query: { target_user_id: "target" } });
  });
});
