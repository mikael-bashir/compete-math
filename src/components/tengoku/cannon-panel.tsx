"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GitCommitHorizontal,
  GitPullRequest,
  Layers,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import {
  CANNON_CAPS,
  type IntakeConfig,
  type LibrarySourceEntry,
  type RegisteredSourceInfo,
} from "@/app/lib/cannon/schema";
import type { CannonDashboardState, LedgerEntry } from "@/app/lib/cannon/github";

type PanelTab = "unprocessed" | "updates" | "queue" | "all";
type UnprocessedFilter =
  | "all"
  | "ready"
  | "emissary_only"
  | "not_staged"
  | "staged"
  | "has_update";
type AllFilter =
  | "all"
  | "unprocessed"
  | "processed"
  | "has_update"
  | "emissary_only"
  | "staged";
type UpdateFilter =
  | "all"
  | "in_tengoku"
  | "pre_intake"
  | "toolchain_changed"
  | "same_toolchain";
type CatalogSort = "alpha" | "toolchain_desc" | "toolchain_asc";
type UpdateSort = "theorems" | "lines" | "commits" | "alpha";

const SAFE_GH_REPO_RE = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;
const SAFE_HEX_SHA_RE = /^[0-9a-f]{7,40}$/;
const PAGE_STEP = 40;

function parseSafeGitHubRepo(url?: string | null): { owner: string; repo: string } | null {
  if (!url) return null;
  const m = SAFE_GH_REPO_RE.exec(url);
  if (!m) return null;
  return { owner: m[1], repo: m[2] };
}

function buildSafeGitHubRepoHref(url?: string | null): string | null {
  const parts = parseSafeGitHubRepo(url);
  if (!parts) return null;
  return `https://github.com/${encodeURIComponent(parts.owner)}/${encodeURIComponent(parts.repo)}`;
}

function buildSafeGitHubCompareHref(
  repoUrl?: string | null,
  fromSha?: string | null,
  toSha?: string | null,
): string | null {
  const parts = parseSafeGitHubRepo(repoUrl);
  const from = fromSha?.trim().toLowerCase() ?? "";
  const to = toSha?.trim().toLowerCase() ?? "";
  if (!parts || !SAFE_HEX_SHA_RE.test(from) || !SAFE_HEX_SHA_RE.test(to)) return null;
  return `https://github.com/${encodeURIComponent(parts.owner)}/${encodeURIComponent(parts.repo)}/compare/${encodeURIComponent(from.slice(0, 12))}...${encodeURIComponent(to.slice(0, 12))}`;
}

function shortToolchain(tc?: string | null): string {
  if (!tc) return "unknown";
  return tc.replace(/^leanprover\/lean4:/, "");
}

function toolchainRank(tc?: string | null): number {
  const m = (tc ?? "").match(/v(\d+)\.(\d+)\.(\d+)(?:-rc(\d+))?/);
  if (!m) return 0;
  const major = Number(m[1]) || 0;
  const minor = Number(m[2]) || 0;
  const patch = Number(m[3]) || 0;
  const rc = m[4] ? Number(m[4]) : 99;
  return major * 1_000_000 + minor * 10_000 + patch * 100 + rc;
}

function shortRepoSlug(repoUrl: string): string {
  return repoUrl.replace(/^https:\/\/github\.com\//, "");
}

function formatUtcStamp(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function defaultLibraryEntry(reg: RegisteredSourceInfo): LibrarySourceEntry {
  return {
    kind: "library",
    enabled: false,
    target: "sandbox",
    commit: reg.commit,
    retry_nonce: 0,
    options: {
      frugal_fallback: "auto",
      per_module_export: "on",
      split_check: "auto",
      heavy_swap_gb: 48,
      parts_size: 300,
      only_modules: [],
    },
  };
}

function ledgerBadge(entry?: LedgerEntry): { label: string; className: string } {
  const status = entry?.status ?? "idle";
  if (status === "completed" || status === "succeeded") {
    return {
      label: status,
      className: "border-emerald-400/30 bg-emerald-500/10 text-emerald-300",
    };
  }
  if (status === "running") {
    return {
      label: "running",
      className: "border-sky-400/30 bg-sky-500/10 text-sky-300",
    };
  }
  if (status === "failed") {
    return {
      label: "failed (locked)",
      className: "border-rose-400/30 bg-rose-500/10 text-rose-300",
    };
  }
  if (status === "skipped") {
    return {
      label: "skipped",
      className: "border-amber-400/30 bg-amber-500/10 text-amber-300",
    };
  }
  return {
    label: "idle",
    className: "border-white/10 bg-white/[0.03] text-white/50",
  };
}

export function CannonPanel() {
  const [expanded, setExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<PanelTab>("unprocessed");
  const [state, setState] = useState<CannonDashboardState | null>(null);
  const [draft, setDraft] = useState<IntakeConfig | null>(null);
  const [selectedAddKey, setSelectedAddKey] = useState("");
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prResult, setPrResult] = useState<{ prNumber: number } | null>(null);

  // Filter / search state for catalog and updates views
  const [searchQuery, setSearchQuery] = useState("");
  const [toolchainFilter, setToolchainFilter] = useState("all");
  const [licenceFilter, setLicenceFilter] = useState("all");
  const [unprocessedFilter, setUnprocessedFilter] = useState<UnprocessedFilter>("all");
  const [allFilter, setAllFilter] = useState<AllFilter>("all");
  const [updateFilter, setUpdateFilter] = useState<UpdateFilter>("all");
  const [catalogSort, setCatalogSort] = useState<CatalogSort>("alpha");
  const [updateSort, setUpdateSort] = useState<UpdateSort>("theorems");
  const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);

  // Per-source state for upstream update PR actions
  const [updatingKey, setUpdatingKey] = useState<string | null>(null);
  const [updatePrByKey, setUpdatePrByKey] = useState<
    Record<string, { prNumber: number; prUrl: string }>
  >({});
  const [updateErrorByKey, setUpdateErrorByKey] = useState<Record<string, string>>({});

  async function loadDashboard() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/tengoku/cannon/config", { cache: "no-store" });
      const data = (await res.json()) as CannonDashboardState & { error?: string };
      if (!res.ok) {
        setError(data.error ?? `Failed to load cannon state (${res.status}).`);
        return;
      }
      setState(data);
      setDraft({
        ...data.intake,
        global: {
          ...data.intake.global,
          max_concurrent_sources: Math.min(
            data.intake.global.max_concurrent_sources,
            CANNON_CAPS.maxConcurrentSources,
          ),
        },
      });
    } catch {
      setError("Network error while reading cannon configuration.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (expanded && !state && !loading) {
      void loadDashboard();
    }
  }, [expanded, state, loading]);

  function updateLibrary(key: string, updater: (prev: LibrarySourceEntry) => LibrarySourceEntry) {
    if (!draft) return;
    const cur = draft.sources[key];
    if (!cur || cur.kind !== "library") return;
    setDraft({
      ...draft,
      sources: {
        ...draft.sources,
        [key]: updater(cur),
      },
    });
  }

  function stageSource(reg: RegisteredSourceInfo) {
    if (!draft || draft.sources[reg.key]) return;
    setDraft({
      ...draft,
      sources: {
        ...draft.sources,
        [reg.key]: defaultLibraryEntry(reg),
      },
    });
  }

  function unstageSource(key: string) {
    if (!draft || !(key in draft.sources)) return;
    const nextSources = { ...draft.sources };
    delete nextSources[key];
    setDraft({ ...draft, sources: nextSources });
  }

  function addRegisteredSource() {
    if (!draft || !state || !selectedAddKey) return;
    const reg = state.registeredSources.find((s) => s.key === selectedAddKey);
    if (!reg || draft.sources[reg.key]) return;
    stageSource(reg);
    setSelectedAddKey("");
  }

  async function submitConfigPr() {
    if (!draft) return;
    setSaving(true);
    setError(null);
    setPrResult(null);
    try {
      const res = await fetch("/api/tengoku/cannon/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          intake: draft,
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        prUrl?: string;
        prNumber?: number;
      };
      if (!res.ok || !data.ok || typeof data.prNumber !== "number" || data.prNumber <= 0) {
        setError(data.error ?? "Failed to open dead-drop configuration PR.");
        return;
      }
      setPrResult({ prNumber: Math.trunc(data.prNumber) });
      setNote("");
      await loadDashboard();
    } catch {
      setError("Network error while opening dead-drop configuration PR.");
    } finally {
      setSaving(false);
    }
  }

  async function proposeUpstreamUpdate(reg: RegisteredSourceInfo) {
    const upd = reg.update;
    if (!upd) return;
    setUpdatingKey(reg.key);
    setUpdateErrorByKey((prev) => {
      const next = { ...prev };
      delete next[reg.key];
      return next;
    });
    try {
      const res = await fetch("/api/tengoku/cannon/propose-update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: reg.key,
          targetCommit: upd.latest_commit,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        prNumber?: number;
        prUrl?: string;
      };
      if (
        !res.ok ||
        !data.ok ||
        typeof data.prNumber !== "number" ||
        data.prNumber <= 0 ||
        typeof data.prUrl !== "string"
      ) {
        setUpdateErrorByKey((prev) => ({
          ...prev,
          [reg.key]: data.error ?? "Failed to open source-update PR.",
        }));
        return;
      }
      setUpdatePrByKey((prev) => ({
        ...prev,
        [reg.key]: { prNumber: Math.trunc(data.prNumber!), prUrl: data.prUrl! },
      }));
    } catch {
      setUpdateErrorByKey((prev) => ({
        ...prev,
        [reg.key]: "Network error while opening source-update PR.",
      }));
    } finally {
      setUpdatingKey(null);
    }
  }

  function resetFilters() {
    setSearchQuery("");
    setToolchainFilter("all");
    setLicenceFilter("all");
    setUnprocessedFilter("all");
    setAllFilter("all");
    setUpdateFilter("all");
    setVisibleLimit(PAGE_STEP);
  }

  const registeredByKey = useMemo(() => {
    const m = new Map<string, RegisteredSourceInfo>();
    for (const s of state?.registeredSources ?? []) m.set(s.key, s);
    return m;
  }, [state]);

  const summary = useMemo(() => {
    const all = state?.registeredSources ?? [];
    const unprocessed = all.filter((s) => !s.inTengokuMain);
    const processed = all.length - unprocessed.length;
    const updates = all.filter((s) => Boolean(s.update));
    const emissaryOnly = unprocessed.filter((s) => s.inTengokuRegistry === false).length;
    const draftEntries = Object.values(draft?.sources ?? {});
    const stagedLibraries = draftEntries.filter((e) => e.kind === "library");
    const enabledLibraries = stagedLibraries.filter((e) => e.enabled);
    const pct = all.length > 0 ? Math.round((processed / all.length) * 100) : 0;
    return {
      total: all.length,
      unprocessedCount: unprocessed.length,
      processedCount: processed,
      updatesCount: updates.length,
      emissaryOnlyCount: emissaryOnly,
      stagedCount: stagedLibraries.length,
      enabledCount: enabledLibraries.length,
      completionPct: pct,
    };
  }, [state, draft]);

  const hasDraftChanges = useMemo(() => {
    if (!state || !draft) return false;
    const normalizedBase = {
      ...state.intake,
      global: {
        ...state.intake.global,
        max_concurrent_sources: Math.min(
          state.intake.global.max_concurrent_sources,
          CANNON_CAPS.maxConcurrentSources,
        ),
      },
    };
    return JSON.stringify(draft) !== JSON.stringify(normalizedBase);
  }, [state, draft]);

  const toolchainOptions = useMemo(() => {
    const set = new Set<string>();
    for (const s of state?.registeredSources ?? []) {
      if (s.toolchain) set.add(s.toolchain);
    }
    return Array.from(set).sort((a, b) => toolchainRank(b) - toolchainRank(a));
  }, [state]);

  const licenceOptions = useMemo(() => {
    const set = new Set<string>();
    for (const s of state?.registeredSources ?? []) {
      if (s.licence) set.add(s.licence);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [state]);

  const filteredCatalog = useMemo(() => {
    const base = state?.registeredSources ?? [];
    const q = searchQuery.trim().toLowerCase();
    const list = base.filter((s) => {
      if (activeTab === "unprocessed") {
        if (s.inTengokuMain) return false;
        if (unprocessedFilter === "ready" && s.inTengokuRegistry === false) return false;
        if (unprocessedFilter === "emissary_only" && s.inTengokuRegistry !== false) return false;
        if (unprocessedFilter === "not_staged" && draft && s.key in draft.sources) return false;
        if (unprocessedFilter === "staged" && (!draft || !(s.key in draft.sources))) return false;
        if (unprocessedFilter === "has_update" && !s.update) return false;
      } else if (activeTab === "all") {
        if (allFilter === "unprocessed" && s.inTengokuMain) return false;
        if (allFilter === "processed" && !s.inTengokuMain) return false;
        if (allFilter === "has_update" && !s.update) return false;
        if (allFilter === "emissary_only" && s.inTengokuRegistry !== false) return false;
        if (allFilter === "staged" && (!draft || !(s.key in draft.sources))) return false;
      }
      if (toolchainFilter !== "all" && s.toolchain !== toolchainFilter) return false;
      if (licenceFilter !== "all" && (s.licence ?? "") !== licenceFilter) return false;
      if (q) {
        const hay = [
          s.key,
          s.label,
          s.repo,
          s.toolchain,
          s.licence ?? "",
          s.subdir ?? "",
          ...s.roots,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (catalogSort === "toolchain_desc") {
        const diff = toolchainRank(b.toolchain) - toolchainRank(a.toolchain);
        return diff !== 0 ? diff : a.key.localeCompare(b.key);
      }
      if (catalogSort === "toolchain_asc") {
        const diff = toolchainRank(a.toolchain) - toolchainRank(b.toolchain);
        return diff !== 0 ? diff : a.key.localeCompare(b.key);
      }
      return a.key.localeCompare(b.key);
    });
    return list;
  }, [
    state,
    draft,
    activeTab,
    searchQuery,
    toolchainFilter,
    licenceFilter,
    unprocessedFilter,
    allFilter,
    catalogSort,
  ]);

  const filteredUpdates = useMemo(() => {
    const base = (state?.registeredSources ?? []).filter((s) => Boolean(s.update));
    const q = searchQuery.trim().toLowerCase();
    const list = base.filter((s) => {
      const u = s.update!;
      if (updateFilter === "in_tengoku" && !s.inTengokuMain) return false;
      if (updateFilter === "pre_intake" && s.inTengokuMain) return false;
      if (updateFilter === "toolchain_changed" && !u.toolchain_changed) return false;
      if (updateFilter === "same_toolchain" && u.toolchain_changed) return false;
      if (licenceFilter !== "all" && (u.licence ?? s.licence ?? "") !== licenceFilter) return false;
      if (q) {
        const hay = [
          s.key,
          s.label,
          s.repo,
          u.latest_toolchain ?? "",
          u.registered_toolchain ?? "",
          u.licence ?? "",
          ...u.reasons,
          ...s.roots,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      const ua = a.update!;
      const ub = b.update!;
      if (updateSort === "theorems") {
        const d = (ub.theorem_delta ?? ub.latest_theorems) - (ua.theorem_delta ?? ua.latest_theorems);
        if (d !== 0) return d;
        return ub.lean_additions - ua.lean_additions;
      }
      if (updateSort === "lines") {
        const d = ub.lean_additions - ua.lean_additions;
        if (d !== 0) return d;
        return ub.commits_ahead - ua.commits_ahead;
      }
      if (updateSort === "commits") {
        const d = ub.commits_ahead - ua.commits_ahead;
        if (d !== 0) return d;
        return ub.lean_additions - ua.lean_additions;
      }
      return a.key.localeCompare(b.key);
    });
    return list;
  }, [state, searchQuery, updateFilter, licenceFilter, updateSort]);

  const availableToAdd =
    state && draft
      ? state.registeredSources.filter((s) => !(s.key in draft.sources))
      : [];

  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    toolchainFilter !== "all" ||
    licenceFilter !== "all" ||
    (activeTab === "unprocessed" && unprocessedFilter !== "all") ||
    (activeTab === "all" && allFilter !== "all") ||
    (activeTab === "updates" && updateFilter !== "all");

  function switchTab(next: PanelTab) {
    setActiveTab(next);
    setVisibleLimit(PAGE_STEP);
  }

  return (
    <div className="not-prose mt-4 rounded-2xl border border-amber-400/25 bg-[#070b10]/90 p-4 text-left font-code text-xs text-white/80 shadow-[0_0_40px_rgba(0,0,0,0.45)] backdrop-blur-sm">
      {/* Top collapsible header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex flex-wrap items-center gap-2 text-left text-xs font-semibold text-amber-300 transition-colors hover:text-amber-200"
        >
          {expanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          <ShieldCheck className="size-4" />
          <span>Tengoku Intake &amp; Registry Control</span>
          <span className="rounded-full border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-normal text-amber-200/90">
            Maintainer · dead-drop
          </span>
          {state ? (
            <span className="ml-1 inline-flex flex-wrap items-center gap-1.5 font-normal">
              <span className="rounded-full border border-amber-400/30 bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-200">
                {summary.unprocessedCount} unprocessed
              </span>
              {summary.updatesCount > 0 ? (
                <span className="rounded-full border border-cyan-400/40 bg-cyan-500/15 px-2 py-0.5 text-[10px] text-cyan-200">
                  {summary.updatesCount} {summary.updatesCount === 1 ? "update" : "updates"}
                </span>
              ) : null}
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] ${
                  draft?.global.paused
                    ? "border-white/15 bg-white/[0.04] text-white/55"
                    : "border-emerald-400/35 bg-emerald-500/15 text-emerald-300"
                }`}
              >
                {draft?.global.paused ? "cannon paused" : "cannon live"}
              </span>
            </span>
          ) : null}
        </button>

        {expanded ? (
          <button
            type="button"
            onClick={() => void loadDashboard()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.03] px-2.5 py-1 text-[11px] text-white/70 transition-colors hover:border-white/30 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        ) : null}
      </div>

      {expanded ? (
        <div className="mt-4 space-y-4 border-t border-white/10 pt-4">
          {error ? (
            <div className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-rose-200">
              {error}
            </div>
          ) : null}

          {prResult && Number.isSafeInteger(prResult.prNumber) && prResult.prNumber > 0 ? (
            <div className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-emerald-200">
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <GitPullRequest className="size-3.5" />
                Opened schema-checked config PR #{prResult.prNumber} on{" "}
                <code>competemath/dead-drop</code>:{" "}
                <a
                  href={`https://github.com/competemath/dead-drop/pull/${encodeURIComponent(String(prResult.prNumber))}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 underline"
                >
                  review &amp; merge <ExternalLink className="size-3" />
                </a>
              </span>
            </div>
          ) : null}

          {loading && !draft ? (
            <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.02] px-3 py-4 text-white/55">
              <RefreshCw className="size-3.5 animate-spin text-amber-300" />
              Loading registries, live Tengoku intake tree, upstream updates, and dead-drop ledger…
            </div>
          ) : null}

          {draft && state ? (
            <>
              {/* KPI summary strip (clickable quick navigation) */}
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                <button
                  type="button"
                  onClick={() => switchTab("unprocessed")}
                  className={`group rounded-xl border p-3 text-left transition-all ${
                    activeTab === "unprocessed"
                      ? "border-amber-400/50 bg-amber-500/10 shadow-[0_0_20px_rgba(251,191,36,0.08)]"
                      : "border-white/10 bg-white/[0.02] hover:border-amber-400/30 hover:bg-white/[0.04]"
                  }`}
                >
                  <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-amber-300/90">
                    <span>Unprocessed</span>
                    <Layers className="size-3.5 opacity-75" />
                  </div>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span className="text-xl font-semibold text-white">
                      {summary.unprocessedCount}
                    </span>
                    <span className="text-[11px] text-white/45">
                      of {summary.total} registered
                    </span>
                  </div>
                  <p className="mt-1 text-[10px] text-white/45">
                    {summary.emissaryOnlyCount > 0
                      ? `${summary.emissaryOnlyCount} emissary-only · ${summary.unprocessedCount - summary.emissaryOnlyCount} synced`
                      : "All synced across both registries"}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => switchTab("updates")}
                  className={`group rounded-xl border p-3 text-left transition-all ${
                    activeTab === "updates"
                      ? "border-cyan-400/55 bg-cyan-500/12 shadow-[0_0_22px_rgba(34,211,238,0.12)]"
                      : summary.updatesCount > 0
                        ? "border-cyan-400/30 bg-cyan-500/[0.05] hover:border-cyan-400/50 hover:bg-cyan-500/10"
                        : "border-white/10 bg-white/[0.02] hover:border-white/20"
                  }`}
                >
                  <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-cyan-300">
                    <span>Upstream Updates</span>
                    <ArrowUpCircle className="size-3.5 opacity-85" />
                  </div>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span className="text-xl font-semibold text-white">
                      {summary.updatesCount}
                    </span>
                    <span className="text-[11px] text-cyan-200/70">
                      {summary.updatesCount > 0 ? "criteria-verified" : "up to date"}
                    </span>
                  </div>
                  <p className="mt-1 truncate text-[10px] text-white/45">
                    {state.updatesGeneratedAt
                      ? `Scanned ${formatUtcStamp(state.updatesGeneratedAt)}`
                      : "Run tengoku-osint check-updates"}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => switchTab("queue")}
                  className={`group rounded-xl border p-3 text-left transition-all ${
                    activeTab === "queue"
                      ? "border-emerald-400/50 bg-emerald-500/10 shadow-[0_0_20px_rgba(52,211,153,0.08)]"
                      : "border-white/10 bg-white/[0.02] hover:border-emerald-400/30 hover:bg-white/[0.04]"
                  }`}
                >
                  <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-emerald-300/90">
                    <span>Cannon Queue</span>
                    <GitPullRequest className="size-3.5 opacity-75" />
                  </div>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span className="text-xl font-semibold text-white">
                      {summary.enabledCount}
                    </span>
                    <span className="text-[11px] text-white/45">
                      enabled / {summary.stagedCount} staged
                    </span>
                  </div>
                  <p className="mt-1 text-[10px] text-white/45">
                    {draft.global.paused ? "Paused" : `Live · ${draft.global.default_target}`} ·{" "}
                    {state.openPrs.length} open PR{state.openPrs.length === 1 ? "" : "s"}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => switchTab("all")}
                  className={`group rounded-xl border p-3 text-left transition-all ${
                    activeTab === "all"
                      ? "border-white/35 bg-white/[0.07]"
                      : "border-white/10 bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.04]"
                  }`}
                >
                  <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-white/60">
                    <span>In Tengoku Main</span>
                    <CheckCircle2 className="size-3.5 text-emerald-300/80" />
                  </div>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span className="text-xl font-semibold text-emerald-300">
                      {summary.processedCount}
                    </span>
                    <span className="text-[11px] text-white/45">
                      ({summary.completionPct}%)
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-300 transition-all"
                      style={{ width: `${summary.completionPct}%` }}
                    />
                  </div>
                </button>
              </div>

              {/* Segmented Tab Navigation */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
                <div className="inline-flex flex-wrap gap-1 rounded-xl border border-white/10 bg-black/35 p-1">
                  <button
                    type="button"
                    onClick={() => switchTab("unprocessed")}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] transition-colors ${
                      activeTab === "unprocessed"
                        ? "bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/40"
                        : "text-white/60 hover:text-white"
                    }`}
                  >
                    <span>Unprocessed</span>
                    <span className="rounded-full bg-black/40 px-1.5 py-0.2 text-[10px]">
                      {summary.unprocessedCount}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => switchTab("updates")}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] transition-colors ${
                      activeTab === "updates"
                        ? "bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/45"
                        : "text-white/60 hover:text-cyan-200"
                    }`}
                  >
                    <Sparkles className="size-3" />
                    <span>Updates</span>
                    <span
                      className={`rounded-full px-1.5 py-0.2 text-[10px] ${
                        summary.updatesCount > 0
                          ? "bg-cyan-400/20 text-cyan-200"
                          : "bg-black/40 text-white/50"
                      }`}
                    >
                      {summary.updatesCount}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => switchTab("queue")}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] transition-colors ${
                      activeTab === "queue"
                        ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40"
                        : "text-white/60 hover:text-white"
                    }`}
                  >
                    <span>Cannon Queue</span>
                    <span className="rounded-full bg-black/40 px-1.5 py-0.2 text-[10px]">
                      {summary.stagedCount}
                    </span>
                    {hasDraftChanges ? (
                      <span
                        className="size-1.5 rounded-full bg-amber-300"
                        title="Unsaved draft changes"
                      />
                    ) : null}
                  </button>

                  <button
                    type="button"
                    onClick={() => switchTab("all")}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] transition-colors ${
                      activeTab === "all"
                        ? "bg-white/15 text-white ring-1 ring-white/25"
                        : "text-white/60 hover:text-white"
                    }`}
                  >
                    <span>All Registered</span>
                    <span className="rounded-full bg-black/40 px-1.5 py-0.2 text-[10px]">
                      {summary.total}
                    </span>
                  </button>
                </div>

                {hasDraftChanges && activeTab !== "queue" ? (
                  <button
                    type="button"
                    onClick={() => switchTab("queue")}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-3 py-1.5 text-[11px] text-emerald-200 transition-colors hover:bg-emerald-500/25"
                  >
                    <GitPullRequest className="size-3" />
                    Review staged changes &amp; open PR
                    <ArrowRight className="size-3" />
                  </button>
                ) : null}
              </div>

              {/* ============================================================
                  TAB 1 & TAB 4: UNPROCESSED / ALL REGISTERED CATALOG
                 ============================================================ */}
              {activeTab === "unprocessed" || activeTab === "all" ? (
                <div className="space-y-3">
                  {/* Search + Filter Toolbar */}
                  <div className="grid gap-2 rounded-xl border border-white/10 bg-black/30 p-3 sm:grid-cols-2 lg:grid-cols-[1.5fr_repeat(3,minmax(0,1fr))]">
                    <div className="relative">
                      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-white/35" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => {
                          setSearchQuery(e.target.value);
                          setVisibleLimit(PAGE_STEP);
                        }}
                        placeholder="Search key, repo, root module, toolchain…"
                        className="w-full rounded-lg border border-white/15 bg-[#0a0f14] py-1.5 pr-7 pl-8 text-xs text-white outline-none placeholder:text-white/35 focus:border-amber-400/50"
                      />
                      {searchQuery ? (
                        <button
                          type="button"
                          onClick={() => setSearchQuery("")}
                          className="absolute top-1/2 right-2 -translate-y-1/2 text-white/40 hover:text-white"
                          aria-label="Clear search"
                        >
                          <X className="size-3.5" />
                        </button>
                      ) : null}
                    </div>

                    {activeTab === "unprocessed" ? (
                      <select
                        value={unprocessedFilter}
                        onChange={(e) => {
                          setUnprocessedFilter(e.target.value as UnprocessedFilter);
                          setVisibleLimit(PAGE_STEP);
                        }}
                        className="rounded-lg border border-white/15 bg-[#0a0f14] px-2.5 py-1.5 text-xs text-white"
                      >
                        <option value="all">Status: all unprocessed</option>
                        <option value="ready">Ready (in both registries)</option>
                        <option value="emissary_only">Emissary only (needs sync)</option>
                        <option value="not_staged">Not yet staged in cannon</option>
                        <option value="staged">Staged in cannon</option>
                        <option value="has_update">Has upstream update</option>
                      </select>
                    ) : (
                      <select
                        value={allFilter}
                        onChange={(e) => {
                          setAllFilter(e.target.value as AllFilter);
                          setVisibleLimit(PAGE_STEP);
                        }}
                        className="rounded-lg border border-white/15 bg-[#0a0f14] px-2.5 py-1.5 text-xs text-white"
                      >
                        <option value="all">Status: all registered</option>
                        <option value="unprocessed">Unprocessed only</option>
                        <option value="processed">Processed in Tengoku</option>
                        <option value="has_update">Has upstream update</option>
                        <option value="emissary_only">Emissary only</option>
                        <option value="staged">Staged in cannon</option>
                      </select>
                    )}

                    <select
                      value={toolchainFilter}
                      onChange={(e) => {
                        setToolchainFilter(e.target.value);
                        setVisibleLimit(PAGE_STEP);
                      }}
                      className="rounded-lg border border-white/15 bg-[#0a0f14] px-2.5 py-1.5 text-xs text-white"
                    >
                      <option value="all">Toolchain: all ({toolchainOptions.length})</option>
                      {toolchainOptions.map((tc) => (
                        <option key={tc} value={tc}>
                          {shortToolchain(tc)}
                        </option>
                      ))}
                    </select>

                    <div className="flex gap-2">
                      <select
                        value={licenceFilter}
                        onChange={(e) => {
                          setLicenceFilter(e.target.value);
                          setVisibleLimit(PAGE_STEP);
                        }}
                        className="min-w-0 flex-1 rounded-lg border border-white/15 bg-[#0a0f14] px-2 py-1.5 text-xs text-white"
                      >
                        <option value="all">Licence: all</option>
                        {licenceOptions.map((lic) => (
                          <option key={lic} value={lic}>
                            {lic}
                          </option>
                        ))}
                      </select>

                      <select
                        value={catalogSort}
                        onChange={(e) => setCatalogSort(e.target.value as CatalogSort)}
                        className="min-w-0 flex-1 rounded-lg border border-white/15 bg-[#0a0f14] px-2 py-1.5 text-xs text-white"
                      >
                        <option value="alpha">Sort: A–Z</option>
                        <option value="toolchain_desc">Lean newest</option>
                        <option value="toolchain_asc">Lean oldest</option>
                      </select>
                    </div>
                  </div>

                  {/* Result count bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-[11px] text-white/50">
                    <span>
                      Showing{" "}
                      <strong className="text-white/85">
                        {Math.min(visibleLimit, filteredCatalog.length)}
                      </strong>{" "}
                      of <strong className="text-white/85">{filteredCatalog.length}</strong>{" "}
                      {activeTab === "unprocessed" ? "unprocessed" : "registered"} sources
                    </span>
                    {hasActiveFilters ? (
                      <button
                        type="button"
                        onClick={resetFilters}
                        className="inline-flex items-center gap-1 text-amber-300/90 hover:text-amber-200"
                      >
                        <X className="size-3" />
                        Reset filters
                      </button>
                    ) : null}
                  </div>

                  {filteredCatalog.length === 0 ? (
                    <div className="rounded-xl border border-white/10 bg-white/[0.02] px-4 py-8 text-center text-white/45">
                      No registered sources match the current filters.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {filteredCatalog.slice(0, visibleLimit).map((reg) => {
                        const stagedEntry = draft.sources[reg.key];
                        const isStaged = Boolean(stagedEntry);
                        const isEnabled =
                          stagedEntry?.kind === "library" && stagedEntry.enabled;
                        const repoHref = buildSafeGitHubRepoHref(reg.repo);
                        const led = state.ledger[reg.key];

                        return (
                          <div
                            key={reg.key}
                            className={`rounded-xl border p-3 transition-colors ${
                              reg.inTengokuMain
                                ? "border-white/10 bg-white/[0.02] hover:border-white/20"
                                : "border-amber-400/20 bg-gradient-to-r from-amber-500/[0.04] to-transparent hover:border-amber-400/35"
                            }`}
                          >
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0 flex-1 space-y-1.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <strong className="text-sm text-white">{reg.key}</strong>
                                  {reg.label && reg.label !== reg.key ? (
                                    <span className="text-[11px] text-white/45">
                                      ({reg.label})
                                    </span>
                                  ) : null}

                                  {reg.inTengokuMain ? (
                                    <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">
                                      in tengoku
                                    </span>
                                  ) : (
                                    <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-200">
                                      unprocessed
                                    </span>
                                  )}

                                  {reg.inTengokuRegistry === false ? (
                                    <span
                                      title="Registered in emissary-archangel/sources.json only; add to tengoku/schemas/sources.json before cannon-poll fires."
                                      className="rounded-full border border-rose-400/30 bg-rose-500/10 px-2 py-0.5 text-[10px] text-rose-200"
                                    >
                                      emissary only
                                    </span>
                                  ) : !reg.inTengokuMain ? (
                                    <span className="rounded-full border border-white/15 bg-white/[0.04] px-2 py-0.5 text-[10px] text-white/60">
                                      both registries
                                    </span>
                                  ) : null}

                                  {isEnabled ? (
                                    <span className="rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[10px] text-emerald-200">
                                      cannon enabled
                                    </span>
                                  ) : isStaged ? (
                                    <span className="rounded-full border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-200">
                                      staged
                                    </span>
                                  ) : null}

                                  {reg.update ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSearchQuery(reg.key);
                                        switchTab("updates");
                                      }}
                                      className="inline-flex items-center gap-1 rounded-full border border-cyan-400/40 bg-cyan-500/15 px-2 py-0.5 text-[10px] text-cyan-200 transition-colors hover:bg-cyan-500/25"
                                    >
                                      <ArrowUpCircle className="size-2.5" />
                                      update (+{reg.update.commits_ahead} commits)
                                    </button>
                                  ) : null}

                                  {led ? (
                                    <span
                                      className={`rounded-full border px-2 py-0.5 text-[10px] ${ledgerBadge(led).className}`}
                                    >
                                      ledger: {ledgerBadge(led).label}
                                    </span>
                                  ) : null}
                                </div>

                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-white/55">
                                  {repoHref ? (
                                    <a
                                      href={repoHref}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-white/70 transition-colors hover:text-emerald-300"
                                    >
                                      <span>{shortRepoSlug(reg.repo)}</span>
                                      <ExternalLink className="size-2.5" />
                                    </a>
                                  ) : (
                                    <span>{shortRepoSlug(reg.repo)}</span>
                                  )}

                                  <span className="inline-flex items-center gap-1 text-white/45">
                                    <GitCommitHorizontal className="size-3" />
                                    <code>{reg.commit.slice(0, 10)}</code>
                                  </span>

                                  <span className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-white/75">
                                    {shortToolchain(reg.toolchain)}
                                  </span>

                                  {reg.licence ? (
                                    <span className="rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[10px] text-white/65">
                                      {reg.licence}
                                    </span>
                                  ) : null}

                                  {reg.subdir ? (
                                    <span className="text-[10px] text-white/45">
                                      subdir: <code>{reg.subdir}</code>
                                    </span>
                                  ) : null}
                                </div>

                                {reg.roots.length > 0 ? (
                                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                    <span className="text-[10px] text-white/35">roots:</span>
                                    {reg.roots.slice(0, 5).map((root) => (
                                      <code
                                        key={root}
                                        className="rounded bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-white/70"
                                      >
                                        {root}
                                      </code>
                                    ))}
                                    {reg.roots.length > 5 ? (
                                      <span className="text-[10px] text-white/40">
                                        +{reg.roots.length - 5} more
                                      </span>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>

                              <div className="flex shrink-0 items-center gap-2">
                                {isStaged ? (
                                  <button
                                    type="button"
                                    onClick={() => switchTab("queue")}
                                    className="inline-flex items-center gap-1 rounded-lg border border-sky-400/35 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-200 transition-colors hover:bg-sky-500/20"
                                  >
                                    In Queue
                                    <ArrowRight className="size-3" />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => stageSource(reg)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/35 bg-emerald-500/12 px-2.5 py-1.5 text-[11px] text-emerald-200 transition-colors hover:bg-emerald-500/25"
                                  >
                                    <Plus className="size-3" />
                                    Stage for Intake
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}

                      {filteredCatalog.length > visibleLimit ? (
                        <div className="flex items-center justify-center gap-2 pt-2">
                          <button
                            type="button"
                            onClick={() => setVisibleLimit((n) => n + PAGE_STEP)}
                            className="rounded-lg border border-white/15 bg-white/[0.03] px-3 py-1.5 text-[11px] text-white/75 hover:border-white/30 hover:text-white"
                          >
                            Show {Math.min(PAGE_STEP, filteredCatalog.length - visibleLimit)} more
                          </button>
                          <button
                            type="button"
                            onClick={() => setVisibleLimit(filteredCatalog.length)}
                            className="rounded-lg border border-white/10 px-3 py-1.5 text-[11px] text-white/50 hover:text-white/80"
                          >
                            Show all ({filteredCatalog.length})
                          </button>
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              ) : null}

              {/* ============================================================
                  TAB 2: UPSTREAM UPDATES (DISTINCT FROM USUAL INTAKE)
                 ============================================================ */}
              {activeTab === "updates" ? (
                <div className="space-y-3">
                  {/* Context banner */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-400/25 bg-gradient-to-r from-cyan-500/[0.08] via-sky-500/[0.04] to-transparent px-3.5 py-2.5">
                    <div className="space-y-0.5">
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-cyan-200">
                        <ArrowUpCircle className="size-3.5" />
                        Registered Source Updates (Upgrade Track)
                      </p>
                      <p className="text-[11px] text-white/60">
                        Existing registered libraries with significant upstream growth that still
                        satisfy all Tengoku criteria (public, OSI licence, Lean 4 toolchain, low
                        sorry ratio). Proposing an update opens a live-verified commit-bump PR on{" "}
                        <code>competemath/emissary-archangel</code>.
                      </p>
                    </div>
                    {state.updatesGeneratedAt ? (
                      <span className="shrink-0 rounded-full border border-cyan-400/25 bg-black/30 px-2.5 py-1 text-[10px] text-cyan-200/80">
                        Catalog: {formatUtcStamp(state.updatesGeneratedAt)}
                      </span>
                    ) : null}
                  </div>

                  {/* Updates Search + Filter Toolbar */}
                  <div className="grid gap-2 rounded-xl border border-white/10 bg-black/30 p-3 sm:grid-cols-2 lg:grid-cols-[1.5fr_repeat(3,minmax(0,1fr))]">
                    <div className="relative">
                      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-white/35" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search updates by key, repo, toolchain, reason…"
                        className="w-full rounded-lg border border-white/15 bg-[#0a0f14] py-1.5 pr-7 pl-8 text-xs text-white outline-none placeholder:text-white/35 focus:border-cyan-400/50"
                      />
                      {searchQuery ? (
                        <button
                          type="button"
                          onClick={() => setSearchQuery("")}
                          className="absolute top-1/2 right-2 -translate-y-1/2 text-white/40 hover:text-white"
                          aria-label="Clear search"
                        >
                          <X className="size-3.5" />
                        </button>
                      ) : null}
                    </div>

                    <select
                      value={updateFilter}
                      onChange={(e) => setUpdateFilter(e.target.value as UpdateFilter)}
                      className="rounded-lg border border-white/15 bg-[#0a0f14] px-2.5 py-1.5 text-xs text-white"
                    >
                      <option value="all">Scope: all updates</option>
                      <option value="in_tengoku">In Tengoku (corpus upgrade)</option>
                      <option value="pre_intake">Pre-intake (bump before first run)</option>
                      <option value="toolchain_changed">Toolchain changed</option>
                      <option value="same_toolchain">Same toolchain</option>
                    </select>

                    <select
                      value={licenceFilter}
                      onChange={(e) => setLicenceFilter(e.target.value)}
                      className="rounded-lg border border-white/15 bg-[#0a0f14] px-2.5 py-1.5 text-xs text-white"
                    >
                      <option value="all">Licence: all</option>
                      {licenceOptions.map((lic) => (
                        <option key={lic} value={lic}>
                          {lic}
                        </option>
                      ))}
                    </select>

                    <select
                      value={updateSort}
                      onChange={(e) => setUpdateSort(e.target.value as UpdateSort)}
                      className="rounded-lg border border-white/15 bg-[#0a0f14] px-2.5 py-1.5 text-xs text-white"
                    >
                      <option value="theorems">Sort: theorem growth</option>
                      <option value="lines">Sort: Lean lines added</option>
                      <option value="commits">Sort: commits ahead</option>
                      <option value="alpha">Sort: A–Z</option>
                    </select>
                  </div>

                  {filteredUpdates.length === 0 ? (
                    <div className="rounded-xl border border-white/10 bg-white/[0.02] px-4 py-8 text-center">
                      <p className="text-white/65">
                        {summary.updatesCount === 0
                          ? "No significant criteria-compliant upstream updates are currently queued."
                          : "No upstream updates match your active filters."}
                      </p>
                      {summary.updatesCount === 0 ? (
                        <p className="mt-2 text-[11px] text-white/40">
                          Run{" "}
                          <code className="rounded bg-white/[0.06] px-1.5 py-0.5 text-cyan-200/80">
                            tengoku-osint check-updates -o updates.json
                          </code>{" "}
                          and publish to <code>competemath/dead-drop/updates.json</code>.
                        </p>
                      ) : (
                        <button
                          type="button"
                          onClick={resetFilters}
                          className="mt-2 text-[11px] text-cyan-300 underline"
                        >
                          Reset filters
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {filteredUpdates.map((reg) => {
                        const u = reg.update!;
                        const repoHref = buildSafeGitHubRepoHref(u.repo);
                        const compareHref = buildSafeGitHubCompareHref(
                          u.repo,
                          u.registered_commit,
                          u.latest_commit,
                        );
                        const openedPr = updatePrByKey[reg.key];
                        const cardErr = updateErrorByKey[reg.key];
                        const isBusy = updatingKey === reg.key;
                        const pctGrowth =
                          u.current_theorems &&
                          u.current_theorems > 0 &&
                          u.theorem_delta != null
                            ? Math.round((u.theorem_delta / u.current_theorems) * 100)
                            : null;

                        return (
                          <div
                            key={reg.key}
                            className="rounded-xl border border-cyan-400/30 border-l-4 border-l-cyan-400 bg-gradient-to-br from-cyan-500/[0.07] via-[#09111a] to-[#070b10] p-3.5 shadow-[0_4px_24px_rgba(0,0,0,0.28)]"
                          >
                            {/* Card Header */}
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="inline-flex items-center gap-1 rounded-full border border-cyan-400/50 bg-cyan-500/20 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-cyan-200">
                                    <ArrowUpCircle className="size-3" />
                                    UPDATE
                                  </span>
                                  <strong className="text-sm text-white">{reg.key}</strong>
                                  {reg.inTengokuMain ? (
                                    <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">
                                      in tengoku · re-intake
                                    </span>
                                  ) : (
                                    <span className="rounded-full border border-amber-400/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-200">
                                      pre-intake bump
                                    </span>
                                  )}
                                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-200/90">
                                    <ShieldCheck className="size-2.5" />
                                    criteria ok
                                  </span>
                                  {u.scan_mode === "tree" || u.scan_mode === "github_tree" ? (
                                    <span className="rounded-full border border-white/15 bg-white/[0.05] px-2 py-0.5 text-[10px] text-white/60">
                                      sparse tree scan
                                    </span>
                                  ) : null}
                                </div>

                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-white/55">
                                  {repoHref ? (
                                    <a
                                      href={repoHref}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-white/75 hover:text-cyan-200"
                                    >
                                      {shortRepoSlug(u.repo)}
                                      <ExternalLink className="size-2.5" />
                                    </a>
                                  ) : (
                                    <span>{shortRepoSlug(u.repo)}</span>
                                  )}
                                  {u.stars > 0 ? <span>★ {u.stars.toLocaleString("en-US")}</span> : null}
                                  {u.pushed_at ? (
                                    <span>pushed {u.pushed_at.slice(0, 10)}</span>
                                  ) : null}
                                  {u.subdir ? (
                                    <span>
                                      subdir <code>{u.subdir}</code>
                                    </span>
                                  ) : null}
                                </div>
                              </div>

                              <div className="flex shrink-0 items-center gap-2">
                                {openedPr ? (
                                  <a
                                    href={`https://github.com/competemath/emissary-archangel/pull/${encodeURIComponent(String(openedPr.prNumber))}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/45 bg-emerald-500/15 px-3 py-1.5 text-[11px] text-emerald-200 hover:bg-emerald-500/25"
                                  >
                                    <GitPullRequest className="size-3.5" />
                                    Update PR #{openedPr.prNumber}
                                    <ExternalLink className="size-3" />
                                  </a>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void proposeUpstreamUpdate(reg)}
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/45 bg-cyan-500/15 px-3 py-1.5 text-[11px] font-medium text-cyan-100 transition-colors hover:bg-cyan-500/25 disabled:opacity-50"
                                  >
                                    <GitPullRequest className="size-3.5" />
                                    {isBusy ? "Verifying & opening PR…" : "Propose Update PR"}
                                  </button>
                                )}
                              </div>
                            </div>

                            {cardErr ? (
                              <div className="mt-2 rounded-md border border-rose-400/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
                                {cardErr}
                              </div>
                            ) : null}

                            {/* 4-cell Structured Diff Telemetry Grid */}
                            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                              <div className="rounded-lg border border-white/10 bg-black/35 p-2.5">
                                <div className="text-[10px] uppercase tracking-wider text-white/45">
                                  Commit Delta
                                </div>
                                <div className="mt-1 flex items-center gap-1 text-[11px] text-white/85">
                                  <code className="text-white/55">
                                    {u.registered_commit.slice(0, 7)}
                                  </code>
                                  <ArrowRight className="size-3 text-cyan-300" />
                                  <code className="text-cyan-200">
                                    {u.latest_commit.slice(0, 7)}
                                  </code>
                                </div>
                                {compareHref ? (
                                  <a
                                    href={compareHref}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="mt-1 inline-flex items-center gap-1 text-[10px] text-cyan-300 hover:underline"
                                  >
                                    +{u.commits_ahead.toLocaleString("en-US")} commits · diff
                                    <ExternalLink className="size-2.5" />
                                  </a>
                                ) : (
                                  <div className="mt-1 text-[10px] text-cyan-300">
                                    +{u.commits_ahead.toLocaleString("en-US")} commits
                                  </div>
                                )}
                              </div>

                              <div className="rounded-lg border border-white/10 bg-black/35 p-2.5">
                                <div className="text-[10px] uppercase tracking-wider text-white/45">
                                  Lean Code Diff
                                </div>
                                <div className="mt-1 flex items-baseline gap-1.5 text-xs">
                                  <span className="font-semibold text-emerald-300">
                                    +{u.lean_additions.toLocaleString("en-US")}
                                  </span>
                                  <span className="text-rose-300/80">
                                    -{u.lean_deletions.toLocaleString("en-US")}
                                  </span>
                                  <span className="text-[10px] text-white/45">lines</span>
                                </div>
                                <div className="mt-1 text-[10px] text-white/50">
                                  {u.lean_files_changed} changed · {u.lean_files} total .lean
                                </div>
                              </div>

                              <div className="rounded-lg border border-white/10 bg-black/35 p-2.5">
                                <div className="text-[10px] uppercase tracking-wider text-white/45">
                                  Proved Theorems
                                </div>
                                <div className="mt-1 text-xs text-white">
                                  {u.current_theorems != null ? (
                                    <>
                                      <span className="text-white/55">
                                        {u.current_theorems.toLocaleString("en-US")}
                                      </span>
                                      <span className="mx-1 text-white/35">→</span>
                                      <strong className="text-emerald-300">
                                        {u.latest_theorems.toLocaleString("en-US")}
                                      </strong>
                                      {u.theorem_delta != null ? (
                                        <span className="ml-1 text-[10px] text-emerald-200/85">
                                          ({u.theorem_delta >= 0 ? "+" : ""}
                                          {u.theorem_delta.toLocaleString("en-US")}
                                          {pctGrowth != null ? `, +${pctGrowth}%` : ""})
                                        </span>
                                      ) : null}
                                    </>
                                  ) : (
                                    <strong className="text-emerald-300">
                                      {u.latest_theorems.toLocaleString("en-US")} proved
                                    </strong>
                                  )}
                                </div>
                                <div className="mt-1 text-[10px] text-white/50">
                                  {(u.sorry_ratio * 100).toFixed(1)}% sorry ({u.sorry_declarations}{" "}
                                  decl{u.sorry_declarations === 1 ? "" : "s"})
                                </div>
                              </div>

                              <div className="rounded-lg border border-white/10 bg-black/35 p-2.5">
                                <div className="text-[10px] uppercase tracking-wider text-white/45">
                                  Toolchain &amp; Licence
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
                                  {u.toolchain_changed ? (
                                    <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-200">
                                      {shortToolchain(u.registered_toolchain)} →{" "}
                                      {shortToolchain(u.latest_toolchain)}
                                    </span>
                                  ) : (
                                    <span className="text-white/75">
                                      {shortToolchain(u.latest_toolchain ?? reg.toolchain)}
                                    </span>
                                  )}
                                </div>
                                <div className="mt-1 text-[10px] text-white/50">
                                  {u.licence ?? reg.licence ?? "OSI"} ·{" "}
                                  {u.toolchain_changed ? "toolchain bump" : "same toolchain"}
                                </div>
                              </div>
                            </div>

                            {/* Upgrade Reasons */}
                            {u.reasons.length > 0 ? (
                              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                                <span className="text-[10px] text-white/40">Why flagged:</span>
                                {u.reasons.map((reason) => (
                                  <span
                                    key={reason}
                                    className="rounded-full border border-cyan-400/25 bg-cyan-500/10 px-2 py-0.5 text-[10px] text-cyan-200/90"
                                  >
                                    {reason}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : null}

              {/* ============================================================
                  TAB 3: CANNON QUEUE (EXISTING DEAD-DROP CONTROLS)
                 ============================================================ */}
              {activeTab === "queue" ? (
                <div className="space-y-4">
                  <div className="grid gap-3 rounded-xl border border-white/10 bg-black/30 p-3 sm:grid-cols-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-white/60">Global Paused</span>
                      <Switch
                        checked={draft.global.paused}
                        onCheckedChange={(checked) =>
                          setDraft({
                            ...draft,
                            global: { ...draft.global, paused: checked },
                          })
                        }
                      />
                    </div>

                    <label className="flex items-center justify-between gap-2">
                      <span className="text-white/60">Default Target</span>
                      <select
                        value={draft.global.default_target}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            global: {
                              ...draft.global,
                              default_target: e.target.value as "sandbox" | "prod",
                            },
                          })
                        }
                        className="rounded border border-white/15 bg-[#0a0f14] px-2 py-1 text-xs text-white"
                      >
                        <option value="sandbox">sandbox</option>
                        <option value="prod">prod</option>
                      </select>
                    </label>

                    <label className="flex items-center justify-between gap-2">
                      <span className="text-white/60">Daily Cap (&le;2)</span>
                      <input
                        type="number"
                        min={1}
                        max={CANNON_CAPS.maxDailyDispatches}
                        value={draft.global.max_daily_dispatches}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            global: {
                              ...draft.global,
                              max_daily_dispatches: Math.max(
                                1,
                                Math.min(
                                  CANNON_CAPS.maxDailyDispatches,
                                  Number(e.target.value) || 1,
                                ),
                              ),
                            },
                          })
                        }
                        className="w-16 rounded border border-white/15 bg-[#0a0f14] px-2 py-1 text-right text-xs text-white"
                      />
                    </label>
                  </div>

                  {state.openPrs.length > 0 ? (
                    <div className="rounded-xl border border-amber-400/20 bg-amber-500/[0.05] p-3">
                      <p className="mb-1.5 text-[11px] uppercase tracking-wider text-amber-300">
                        Pending dead-drop Config PRs ({state.openPrs.length})
                      </p>
                      <ul className="space-y-1">
                        {state.openPrs
                          .filter((pr) => Number.isSafeInteger(pr.number) && pr.number > 0)
                          .map((pr) => (
                            <li key={pr.number} className="flex items-center justify-between gap-2">
                              <span className="truncate text-white/75">
                                #{pr.number} · {pr.title}
                              </span>
                              <a
                                href={`https://github.com/competemath/dead-drop/pull/${encodeURIComponent(String(pr.number))}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex shrink-0 items-center gap-1 text-emerald-300 underline"
                              >
                                open <ExternalLink className="size-3" />
                              </a>
                            </li>
                          ))}
                      </ul>
                    </div>
                  ) : null}

                  <div className="space-y-3">
                    {Object.entries(draft.sources).map(([key, entry]) => {
                      if (entry.kind === "self-bump") {
                        return (
                          <div
                            key={key}
                            className="rounded-xl border border-white/10 bg-white/[0.02] p-3 text-white/45"
                          >
                            <div className="flex items-center justify-between">
                              <span>
                                <strong className="text-white/65">{key}</strong> · self-bump
                              </span>
                              <span className="rounded-full border border-white/10 px-2 py-0.5 text-[10px]">
                                reserved / disabled
                              </span>
                            </div>
                          </div>
                        );
                      }

                      const reg = registeredByKey.get(key);
                      const led = state.ledger[key];
                      const badge = ledgerBadge(led);
                      const opts = entry.options ?? {};
                      const isNewlyStaged = !(key in state.intake.sources);

                      return (
                        <div
                          key={key}
                          className="space-y-3 rounded-xl border border-white/10 bg-black/30 p-3.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <strong className="text-sm text-white">{key}</strong>
                              <span
                                className={`inline-block rounded-full border px-2 py-0.5 text-[10px] ${badge.className}`}
                              >
                                ledger: {badge.label}
                              </span>
                              {reg?.inTengokuMain ? (
                                <span className="inline-block rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">
                                  in tengoku
                                </span>
                              ) : (
                                <span className="inline-block rounded-full border border-amber-400/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-200">
                                  unprocessed
                                </span>
                              )}
                              {reg?.update ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSearchQuery(key);
                                    switchTab("updates");
                                  }}
                                  className="inline-flex items-center gap-1 rounded-full border border-cyan-400/35 bg-cyan-500/15 px-2 py-0.5 text-[10px] text-cyan-200 hover:bg-cyan-500/25"
                                >
                                  <ArrowUpCircle className="size-2.5" />
                                  newer version available
                                </button>
                              ) : null}
                              {isNewlyStaged ? (
                                <span className="rounded-full border border-sky-400/30 bg-sky-500/15 px-2 py-0.5 text-[10px] text-sky-200">
                                  unsaved draft
                                </span>
                              ) : null}
                            </div>

                            <div className="flex items-center gap-3">
                              {isNewlyStaged ? (
                                <button
                                  type="button"
                                  onClick={() => unstageSource(key)}
                                  className="inline-flex items-center gap-1 text-[11px] text-rose-300/80 hover:text-rose-200"
                                >
                                  <Trash2 className="size-3" />
                                  Remove
                                </button>
                              ) : null}
                              <div className="flex items-center gap-2">
                                <span className="text-white/60">Enabled</span>
                                <Switch
                                  checked={entry.enabled}
                                  onCheckedChange={(checked) =>
                                    updateLibrary(key, (prev) => ({ ...prev, enabled: checked }))
                                  }
                                />
                              </div>
                            </div>
                          </div>

                          <div className="text-[11px] text-white/45">
                            commit <code>{entry.commit.slice(0, 12)}</code>
                            {reg ? ` · ${shortToolchain(reg.toolchain)}` : ""}
                            {reg?.licence ? ` · ${reg.licence}` : ""}
                            {led?.failure_reason ? (
                              <span className="ml-2 text-rose-300">({led.failure_reason})</span>
                            ) : null}
                          </div>

                          <div className="grid gap-2 sm:grid-cols-3">
                            <label className="flex flex-col gap-1">
                              <span className="text-[11px] text-white/55">Target</span>
                              <select
                                value={entry.target ?? "sandbox"}
                                onChange={(e) =>
                                  updateLibrary(key, (prev) => ({
                                    ...prev,
                                    target: e.target.value as "sandbox" | "prod",
                                  }))
                                }
                                className="rounded border border-white/15 bg-[#0a0f14] px-2 py-1 text-xs text-white"
                              >
                                <option value="sandbox">sandbox</option>
                                <option value="prod">prod</option>
                              </select>
                            </label>

                            <label className="flex flex-col gap-1">
                              <span className="text-[11px] text-white/55">Frugal Fallback</span>
                              <select
                                value={opts.frugal_fallback ?? "auto"}
                                onChange={(e) =>
                                  updateLibrary(key, (prev) => ({
                                    ...prev,
                                    options: {
                                      ...prev.options,
                                      frugal_fallback: e.target.value as "off" | "auto" | "always",
                                    },
                                  }))
                                }
                                className="rounded border border-white/15 bg-[#0a0f14] px-2 py-1 text-xs text-white"
                              >
                                <option value="off">off</option>
                                <option value="auto">auto</option>
                                <option value="always">always</option>
                              </select>
                            </label>

                            <label className="flex flex-col gap-1">
                              <span className="text-[11px] text-white/55">Per-Module Export</span>
                              <select
                                value={opts.per_module_export ?? "on"}
                                onChange={(e) =>
                                  updateLibrary(key, (prev) => ({
                                    ...prev,
                                    options: {
                                      ...prev.options,
                                      per_module_export: e.target.value as
                                        | "off"
                                        | "shadow"
                                        | "on"
                                        | "only",
                                    },
                                  }))
                                }
                                className="rounded border border-white/15 bg-[#0a0f14] px-2 py-1 text-xs text-white"
                              >
                                <option value="off">off</option>
                                <option value="shadow">shadow</option>
                                <option value="on">on</option>
                                <option value="only">only</option>
                              </select>
                            </label>

                            <label className="flex flex-col gap-1">
                              <span className="text-[11px] text-white/55">Split Check</span>
                              <select
                                value={opts.split_check ?? "auto"}
                                onChange={(e) =>
                                  updateLibrary(key, (prev) => ({
                                    ...prev,
                                    options: {
                                      ...prev.options,
                                      split_check: e.target.value as
                                        | "off"
                                        | "shadow"
                                        | "auto"
                                        | "always",
                                    },
                                  }))
                                }
                                className="rounded border border-white/15 bg-[#0a0f14] px-2 py-1 text-xs text-white"
                              >
                                <option value="off">off</option>
                                <option value="shadow">shadow</option>
                                <option value="auto">auto</option>
                                <option value="always">always</option>
                              </select>
                            </label>

                            <label className="flex flex-col gap-1">
                              <span className="text-[11px] text-white/55">Swap GB (0–64)</span>
                              <input
                                type="number"
                                min={0}
                                max={CANNON_CAPS.maxHeavySwapGb}
                                value={opts.heavy_swap_gb ?? 48}
                                onChange={(e) =>
                                  updateLibrary(key, (prev) => ({
                                    ...prev,
                                    options: {
                                      ...prev.options,
                                      heavy_swap_gb: Math.max(
                                        0,
                                        Math.min(
                                          CANNON_CAPS.maxHeavySwapGb,
                                          Number(e.target.value) || 0,
                                        ),
                                      ),
                                    },
                                  }))
                                }
                                className="rounded border border-white/15 bg-[#0a0f14] px-2 py-1 text-xs text-white"
                              />
                            </label>

                            <div className="flex flex-col justify-end gap-1">
                              <span className="text-[11px] text-white/55">
                                Retry Nonce ({entry.retry_nonce ?? 0})
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  updateLibrary(key, (prev) => ({
                                    ...prev,
                                    retry_nonce: Math.min(
                                      CANNON_CAPS.maxRetryNonce,
                                      (prev.retry_nonce ?? 0) + 1,
                                    ),
                                  }))
                                }
                                className="rounded border border-amber-400/30 bg-amber-500/10 px-2 py-1 text-xs text-amber-200 transition-colors hover:bg-amber-500/20"
                              >
                                Bump retry_nonce (+1)
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {availableToAdd.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <select
                        value={selectedAddKey}
                        onChange={(e) => setSelectedAddKey(e.target.value)}
                        className="rounded-lg border border-white/15 bg-[#0a0f14] px-2.5 py-1.5 text-xs text-white"
                      >
                        <option value="">Add registered source to intake.json…</option>
                        {availableToAdd.map((s) => (
                          <option key={s.key} value={s.key}>
                            {s.key} ({shortToolchain(s.toolchain)}
                            {s.inTengokuMain ? " · processed" : " · unprocessed"})
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!selectedAddKey}
                        onClick={addRegisteredSource}
                        className="rounded-lg border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs text-white/80 transition-colors hover:border-emerald-400/40 hover:text-emerald-300 disabled:opacity-40"
                      >
                        Stage source
                      </button>
                    </div>
                  ) : null}

                  <div className="flex flex-col gap-2 border-t border-white/10 pt-3 sm:flex-row sm:items-center">
                    <input
                      type="text"
                      maxLength={240}
                      placeholder="Optional PR summary note…"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      className="flex-1 rounded-lg border border-white/15 bg-[#0a0f14] px-3 py-1.5 text-xs text-white outline-none placeholder:text-white/30 focus:border-emerald-400/50"
                    />
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void submitConfigPr()}
                      className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-4 py-1.5 text-xs text-emerald-200 transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
                    >
                      <GitPullRequest className="size-3.5" />
                      {saving ? "Opening dead-drop PR…" : "Propose config PR"}
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
