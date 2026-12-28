export type RegistrationRoleInput = {
  requestedRole?: string;
  authenticatedRole?: string;
};

const REGISTRATION_ROLES = new Set([
  "customer",
  "barber",
  "staff",
  "admin",
  "super-admin",
]);

export function normalizeRegistrationRole(role: string): string {
  return role.trim().toLowerCase().replace(/_/g, "-");
}

/** Registration defaults to customer; privileged roles require an operator. */
export function resolveRegistrationRole({
  requestedRole,
  authenticatedRole,
}: RegistrationRoleInput): string {
  const role = requestedRole ? normalizeRegistrationRole(requestedRole.trim().toLowerCase()) : undefined;
  if (!role || role === "customer") return "customer";
  if (!REGISTRATION_ROLES.has(role)) {
    throw new Error("Unsupported account role");
  }

  const requesterRole = authenticatedRole
    ? normalizeRegistrationRole(authenticatedRole.trim().toLowerCase())
    : undefined;
  const canProvisionStaff = requesterRole === "admin" || requesterRole === "super-admin";
  if (!canProvisionStaff) {
    throw new Error("Only admins or super-admins can create staff accounts");
  }
  if (role === "super-admin" || role === "super_admin") {
    throw new Error("Super-admin accounts cannot be created through registration");
  }
  return role;
}