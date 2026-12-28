export type AiChatIdentity = {
  id: string;
  role?: string | null;
};

export type AiChatAccess = {
  userId: string | null;
  userRole: string;
  allowPersonalContext: boolean;
  allowAdminContext: boolean;
};

/**
 * Public chat requests may ask public business questions, but request-body
 * identity claims are never authentication. Only a middleware-verified user
 * can receive role-specific context.
 */
export type UntrustedAiChatClaims = {
  userId?: string | null;
  userRole?: string | null;
};

/**
 * Public chat requests may ask public business questions, but request-body
 * identity claims are never authentication. Only a middleware-verified user
 * can receive role-specific context.
 */
export function resolveAiChatAccess(
  authenticatedUser: AiChatIdentity | null,
  _untrustedClaims?: UntrustedAiChatClaims,
): AiChatAccess {
  if (!authenticatedUser) {
    return {
      userId: null,
      userRole: "guest",
      allowPersonalContext: false,
      allowAdminContext: false,
    };
  }

  const role = authenticatedUser.role || "guest";
  return {
    userId: authenticatedUser.id,
    userRole: role,
    allowPersonalContext: role === "customer" || role === "barber",
    allowAdminContext: role === "admin",
  };
}

export function canLoadAdminAiContext(access: AiChatAccess): boolean {
  return access.allowAdminContext;
}

export function canLoadPersonalAiContext(access: AiChatAccess, role: string): boolean {
  return access.allowPersonalContext && access.userRole === role;
}
