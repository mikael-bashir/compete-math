"use client";

import { useState, type FormEvent } from "react";
import { ExternalLink, GitPullRequest, Plus } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

export function RequestSourceDialog() {
  const [open, setOpen] = useState(false);
  const [repoUrl, setRepoUrl] = useState("");
  const [rootsRaw, setRootsRaw] = useState("");
  const [subdir, setSubdir] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdPr, setCreatedPr] = useState<{ prNumber: number } | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setCreatedPr(null);

    const roots = rootsRaw
      .split(",")
      .map((r) => r.trim())
      .filter(Boolean);

    if (roots.length === 0) {
      setError("Enter at least one top-level Lean root module (e.g. Carleson, Solution).");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/tengoku/cannon/register-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repoUrl: repoUrl.trim(),
          roots,
          ...(subdir.trim() ? { subdir: subdir.trim() } : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        prUrl?: string;
        prNumber?: number;
      };
      if (!res.ok || !data.ok || typeof data.prNumber !== "number" || data.prNumber <= 0) {
        setError(data.error ?? "Could not submit registration request.");
        return;
      }
      setCreatedPr({ prNumber: Math.trunc(data.prNumber) });
      setRepoUrl("");
      setRootsRaw("");
      setSubdir("");
      setNotes("");
    } catch {
      setError("Network error while submitting library request.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className="not-prose inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.03] px-3.5 py-1.5 font-code text-xs text-white/70 transition-colors hover:border-emerald-400/40 hover:text-emerald-300"
        >
          <Plus className="size-3.5" />
          Request a Lean library
        </button>
      </DialogTrigger>
      <DialogContent className="border-white/15 bg-[#0d141b] text-white sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-code text-base text-white">
            Request a Lean 4 Library
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed text-white/60">
            Validates the public GitHub repository, open-source license, Lean 4 toolchain, and Lake
            roots, then opens a registration PR gated by CI smoke tests and maintainer approval.
            Limited to 2 requests per day.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3.5 font-code text-xs">
          <div>
            <label htmlFor="cannon-req-repo" className="mb-1 block text-white/70">
              GitHub Repository URL
            </label>
            <input
              id="cannon-req-repo"
              type="url"
              required
              placeholder="https://github.com/owner/lean-project"
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              className="w-full rounded-md border border-white/15 bg-white/[0.03] px-3 py-2 text-xs text-white outline-none placeholder:text-white/30 focus:border-emerald-400/50"
            />
          </div>

          <div>
            <label htmlFor="cannon-req-roots" className="mb-1 block text-white/70">
              Top-Level Lean Roots (comma-separated)
            </label>
            <input
              id="cannon-req-roots"
              type="text"
              required
              placeholder="Main, Theorems, Definitions"
              value={rootsRaw}
              onChange={(e) => setRootsRaw(e.target.value)}
              className="w-full rounded-md border border-white/15 bg-white/[0.03] px-3 py-2 text-xs text-white outline-none placeholder:text-white/30 focus:border-emerald-400/50"
            />
          </div>

          <div>
            <label htmlFor="cannon-req-subdir" className="mb-1 block text-white/70">
              Lake Subdirectory <span className="text-white/40">(optional)</span>
            </label>
            <input
              id="cannon-req-subdir"
              type="text"
              placeholder="e.g. grh-compact"
              value={subdir}
              onChange={(e) => setSubdir(e.target.value)}
              className="w-full rounded-md border border-white/15 bg-white/[0.03] px-3 py-2 text-xs text-white outline-none placeholder:text-white/30 focus:border-emerald-400/50"
            />
          </div>

          <div>
            <label htmlFor="cannon-req-notes" className="mb-1 block text-white/70">
              Notes <span className="text-white/40">(optional)</span>
            </label>
            <textarea
              id="cannon-req-notes"
              rows={2}
              maxLength={500}
              placeholder="Key theorems or paper link"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full rounded-md border border-white/15 bg-white/[0.03] px-3 py-2 text-xs text-white outline-none placeholder:text-white/30 focus:border-emerald-400/50"
            />
          </div>

          {error ? (
            <p className="rounded-md border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {error}
            </p>
          ) : null}

          {createdPr && Number.isSafeInteger(createdPr.prNumber) && createdPr.prNumber > 0 ? (
            <div className="rounded-md border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
              <span className="inline-flex items-center gap-1.5">
                <GitPullRequest className="size-3.5" />
                Opened registration PR #{createdPr.prNumber}:{" "}
                <a
                  href={`https://github.com/competemath/emissary-archangel/pull/${encodeURIComponent(String(createdPr.prNumber))}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 underline"
                >
                  view on GitHub <ExternalLink className="size-3" />
                </a>
              </span>
            </div>
          ) : null}

          <DialogFooter className="pt-2">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center justify-center rounded-md border border-emerald-400/40 bg-emerald-500/15 px-4 py-2 font-code text-xs text-emerald-200 transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
            >
              {submitting ? "Validating & opening PR…" : "Open registration PR"}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
