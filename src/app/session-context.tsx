import { createContext, useContext, type ReactNode } from "react";
import type { SignedInUser } from "@/core/platform";

interface SessionValue {
  user: SignedInUser;
  signOut: () => void;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ value, children }: { value: SessionValue; children: ReactNode }) {
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/** For screens that also render outside a session (component tests, first-run screens). */
export function useOptionalSession(): SessionValue | null {
  return useContext(SessionContext);
}

/** Hides owner-only controls from staff. The services refuse staff regardless; this only avoids dead buttons. */
export function useIsOwner(): boolean {
  const value = useContext(SessionContext);
  return value === null || value.user.role === "OWNER";
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside a signed-in screen.");
  return value;
}
