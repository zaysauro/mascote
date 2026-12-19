"use client";

import { createContext, useContext } from "react";
import type { Branding, Session } from "./api";

export interface SessionContextValue {
  session: Session;
  can: (perm: string) => boolean;
  canAny: (perms: string[]) => boolean;
  updateBranding: (b: Branding & { locale?: string; timezone?: string }) => void;
}

export const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside the app shell");
  return ctx;
}
