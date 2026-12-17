import type { Scope } from "./scopes.js";

/** Who is calling, as established by a verified access or device token. */
export interface Principal {
  clientId: string;
  scopes: readonly Scope[];
  /** Device label, for device tokens. */
  label?: string;
}

export const hasScope = (p: Principal, scope: Scope): boolean => p.scopes.includes(scope);
