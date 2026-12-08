"use client";

import { EyeOff } from "lucide-react";
import { isOrgUrl } from "@/app/lib/constants/site";
import { useOrgHidden } from "./org-status-context";

// What a visitor sees while GitHub has the CompeteMath organisation flagged and hidden: a banner at the top of each research page, and
// a small note beside every link into the organisation, since each of those opens a 404 for now. Whether they show is GitHub's own
// answer, checked every ten minutes (lib/org-status.ts) and passed down by the root layout, so they go away on their own once the
// organisation is public again. Client components, so pages and client components alike can render them.

const WHY = "GitHub has flagged the CompeteMath organisation, so it is hidden from public view for now. We are working to make it available again.";

/** The banner for a page about one of the organisation's repositories. `repo` names it in the text. */
export function OrgHiddenBanner({ repo, className = "" }: { repo?: string; className?: string }) {
  const hidden = useOrgHidden();
  if (!hidden) return null;
  return (
    <div
      role="status"
      className={`not-prose relative overflow-hidden rounded-xl border border-amber-400/35 bg-gradient-to-r from-amber-400/[0.12] via-amber-400/[0.05] to-transparent px-4 py-4 text-left shadow-[0_0_40px_-12px_rgba(251,191,36,0.35)] sm:px-5 ${className}`}
    >
      <span aria-hidden="true" className="absolute inset-y-0 left-0 w-1 bg-amber-400/80" />
      <div className="flex items-start gap-3.5">
        <span aria-hidden="true" className="mt-0.5 hidden h-8 w-8 shrink-0 sm:flex items-center justify-center rounded-full bg-amber-400/15 text-amber-300 ring-1 ring-amber-400/30">
          <EyeOff className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <p className="mb-0 flex items-center gap-2 font-code text-[11px] font-semibold uppercase tracking-[0.2em] text-amber-300!">
            <span className="relative flex h-2 w-2" aria-hidden="true">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-60 motion-reduce:animate-none" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-400" />
            </span>
            Our GitHub organisation is temporarily hidden
          </p>
          <p className="mt-1.5 mb-0 text-sm leading-relaxed text-white/75!">
            GitHub has flagged the CompeteMath organisation, so it and its repositories{repo ? <>, {repo} included,</> : null} are
            not visible to the public right now, and links to them will not open. We are working to make it available again.
          </p>
        </div>
      </div>
    </div>
  );
}

/** The note beside a link into the organisation. */
export function OrgHiddenNote() {
  const hidden = useOrgHidden();
  if (!hidden) return null;
  return (
    <span
      title={WHY}
      className="not-prose ml-1.5 inline-flex translate-y-[-1px] items-center gap-1 whitespace-nowrap rounded-full border border-amber-400/35 bg-amber-400/10 px-1.5 py-px align-middle font-code text-[10px] font-normal normal-case leading-tight tracking-normal text-amber-300!"
    >
      <EyeOff aria-hidden="true" className="h-2.5 w-2.5" />
      temporarily hidden
      <span className="sr-only">: {WHY}</span>
    </span>
  );
}

/** A line under something that does not work while the organisation is hidden, such as a command that downloads from it. */
export function OrgHiddenCaveat({ children }: { children: React.ReactNode }) {
  const hidden = useOrgHidden();
  if (!hidden) return null;
  return (
    <p className="not-prose mt-2 mb-0 flex items-start gap-1.5 text-xs leading-relaxed text-amber-300!">
      <EyeOff aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** `OrgHiddenNote` for a link that may or may not point into the organisation (a search result's source, say). */
export function OrgHiddenNoteFor({ href }: { href: string | null | undefined }) {
  return isOrgUrl(href) ? <OrgHiddenNote /> : null;
}
