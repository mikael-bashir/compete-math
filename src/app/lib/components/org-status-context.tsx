"use client";

import { createContext, useContext } from "react";

// Whether the notices of org-notice.tsx show, decided once per render on the server (isOrgHidden in lib/org-status.ts, called by the
// root layout) and handed to every component below it, server-rendered or client. Outside the provider: no notices.
const OrgHiddenContext = createContext(false);

export function OrgStatusProvider({ hidden, children }: { hidden: boolean; children: React.ReactNode }) {
  return <OrgHiddenContext.Provider value={hidden}>{children}</OrgHiddenContext.Provider>;
}

export function useOrgHidden(): boolean {
  return useContext(OrgHiddenContext);
}
