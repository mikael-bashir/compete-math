// Whether GitHub is hiding the competemath organisation from the public, as GitHub itself answers a logged-out visitor. The notices
// (components/org-notice.tsx) show while it is hidden and go away on their own once it is public again, within ten minutes.
//
// GitHub flagged and hid the organisation on 2026-12-08. From then on its page and every file of its repositories answered a
// logged-out visitor with 404, while the REST API's /orgs/competemath still answered 200: that address says nothing, so it is not asked.
//
// The answer is cached for ten minutes (one pair of HEAD requests per ten minutes, not one per page view). A check that gets no clear
// answer (a timeout, a rate limit, a server error) is not cached: the last clear answer stands until GitHub gives a new one, and before
// any clear answer the notices stay off, since they only say what GitHub has actually said. ORG_NOTICE=on or =off overrides it.

export type OrgVisibility = "public" | "hidden" | "unknown";

/** The organisation's page and a file of its main repository: both 404 while it is hidden, both 200 once it is public. */
export const ORG_PROBES = ["https://github.com/competemath", "https://raw.githubusercontent.com/competemath/tengoku/main/README.md"] as const;

export const ORG_STATUS_REVALIDATE_SECONDS = 600;

/** What a logged-out visitor is shown: hidden if GitHub answers any probe with 404, public if it answers none with 404 and at least
 * one with 200, unknown otherwise. */
export function visibilityOf(statuses: number[]): OrgVisibility {
  if (statuses.includes(404)) return "hidden";
  if (statuses.includes(200)) return "public";
  return "unknown";
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export async function probeOrg(fetchImpl: Fetch = (u, i) => globalThis.fetch(u, i), timeoutMs = 2500): Promise<OrgVisibility> {
  const statuses = await Promise.all(
    ORG_PROBES.map((url) =>
      fetchImpl(url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(timeoutMs) }).then(
        (r) => r.status,
        () => 0, // no answer
      ),
    ),
  );
  return visibilityOf(statuses);
}

/** Whether to show the notices: ORG_NOTICE=on or =off if set, else GitHub's latest clear answer (`cached`), else (none yet) no. */
export async function resolveOrgHidden(override: string | undefined, cached: () => Promise<boolean>): Promise<boolean> {
  if (override === "on") return true;
  if (override === "off") return false;
  try {
    return await cached();
  } catch {
    return false;
  }
}
