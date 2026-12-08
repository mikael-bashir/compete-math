import { unstable_cache } from "next/cache";
import { ORG_STATUS_REVALIDATE_SECONDS, probeOrg, resolveOrgHidden } from "./org-status-core";

// The cached check behind the organisation notices; what it asks and why is in org-status-core.ts. Server only.

const cachedHidden = unstable_cache(
  async () => {
    const v = await probeOrg();
    if (v === "unknown") throw new Error("GitHub gave no clear answer about the organisation"); // not cached: the last answer stands
    return v === "hidden";
  },
  ["competemath-org-hidden-v1"],
  { revalidate: ORG_STATUS_REVALIDATE_SECONDS },
);

/** Whether to show the notices now (see org-status-core.ts). */
export function isOrgHidden(): Promise<boolean> {
  return resolveOrgHidden(process.env.ORG_NOTICE, cachedHidden);
}
