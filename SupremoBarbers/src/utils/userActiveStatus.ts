export function normalizeUserActiveStatus(user: { isActive?: boolean; is_active?: boolean }): boolean {
  if (user.isActive === false || user.is_active === false) return false;
  if (typeof user.isActive === "boolean") return user.isActive;
  if (typeof user.is_active === "boolean") return user.is_active;
  return true;
}
