"use client";

import { useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GitPullRequest,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import {
  CANNON_CAPS,
  type IntakeConfig,
  type LibrarySourceEntry,
  type RegisteredSourceInfo,
} from "@/app/lib/cannon/schema";
import type { CannonDashboardState, LedgerEntry } from "@/app/lib/cannon/github";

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
  if (status === "completed") {
    return {
      label: "completed",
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
  return {
    label: "idle",
    className: "border-white/10 bg-white/[0.03] text-white/50",
  };
}

export function CannonPanel() {
  const [expanded, setExpanded] = useState(false);
  const [state, setState] = useState<CannonDashboardState | null>(null);
  const [draft, setDraft] = useState<IntakeConfig | null>(null);
  const [selectedAddKey, setSelectedAddKey] = useState("");
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prResult, setPrResult] = useState<{ prNumber: number } | null>(null);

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

  function addRegisteredSource() {
    if (!draft || !state || !selectedAddKey) return;
    const reg = state.registeredSources.find((s) => s.key === selectedAddKey);
    if (!reg || draft.sources[reg.key]) return;
    setDraft({
      ...draft,
      sources: {
        ...draft.sources,
        [reg.key]: defaultLibraryEntry(reg),
      },
    });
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

  const availableToAdd =
    state && draft
      ? state.registeredSources.filter((s) => !(s.key in draft.sources))
      : [];

  return (
    <div className="not-prose mt-4 rounded-xl border border-amber-400/25 bg-white/[0.02] p-4 font-code text-xs text-white/80">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-2 text-left text-xs font-semibold text-amber-300 transition-colors hover:text-amber-200"
        >
          {expanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          <ShieldCheck className="size-4" />
          Intake Cannon Control (Maintainer · dead-drop)
        </button>

        {expanded ? (
          <button
            type="button"
            onClick={() => void loadDashboard()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-white/15 px-2.5 py-1 text-[11px] text-white/60 transition-colors hover:border-white/30 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        ) : null}
      </div>

      {expanded ? (
        <div className="mt-4 space-y-4 border-t border-white/10 pt-4">
          {error ? (
            <div className="rounded-md border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-rose-200">
              {error}
            </div>
          ) : null}

          {prResult && Number.isSafeInteger(prResult.prNumber) && prResult.prNumber > 0 ? (
            <div className="rounded-md border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-emerald-200">
              <span className="inline-flex items-center gap-1.5">
                <GitPullRequest className="size-3.5" />
                Opened schema-checked config PR #{prResult.prNumber} on{" "}
                <code>competemath/dead-drop</code>:{" "}
                <a
                  href={`https://github.com/competemath/dead-drop/pull/${encodeURIComponent(String(prResult.prNumber))}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 underline"
                >
                  review & merge <ExternalLink className="size-3" />
                </a>
              </span>
            </div>
          ) : null}

          {loading && !draft ? (
            <p className="text-white/50">Loading dead-drop intake.json, registries, and ledger…</p>
          ) : null}

          {draft && state ? (
            <>
              <div className="grid gap-3 rounded-lg border border-white/10 bg-black/20 p-3 sm:grid-cols-3">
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
                <div className="rounded-lg border border-amber-400/20 bg-amber-500/[0.05] p-3">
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
                        className="rounded-lg border border-white/10 bg-white/[0.02] p-3 text-white/45"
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

                  const reg = state.registeredSources.find((r) => r.key === key);
                  const led = state.ledger[key];
                  const badge = ledgerBadge(led);
                  const opts = entry.options ?? {};

                  return (
                    <div
                      key={key}
                      className="space-y-3 rounded-lg border border-white/10 bg-black/25 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="space-x-2">
                          <strong className="text-sm text-white">{key}</strong>
                          <span
                            className={`inline-block rounded-full border px-2 py-0.5 text-[10px] ${badge.className}`}
                          >
                            ledger: {badge.label}
                          </span>
                          {reg?.inTengokuMain ? (
                            <span className="inline-block rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">
                              in tengoku main
                            </span>
                          ) : null}
                        </div>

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

                      <div className="text-[11px] text-white/45">
                        commit <code>{entry.commit.slice(0, 12)}</code>
                        {reg ? ` · ${reg.toolchain}` : ""}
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
                    className="rounded border border-white/15 bg-[#0a0f14] px-2.5 py-1.5 text-xs text-white"
                  >
                    <option value="">Add registered source to intake.json…</option>
                    {availableToAdd.map((s) => (
                      <option key={s.key} value={s.key}>
                        {s.key} ({s.toolchain.replace("leanprover/lean4:", "")})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!selectedAddKey}
                    onClick={addRegisteredSource}
                    className="rounded border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs text-white/80 transition-colors hover:border-emerald-400/40 hover:text-emerald-300 disabled:opacity-40"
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
                  className="flex-1 rounded border border-white/15 bg-[#0a0f14] px-3 py-1.5 text-xs text-white outline-none placeholder:text-white/30 focus:border-emerald-400/50"
                />
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void submitConfigPr()}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded border border-emerald-400/40 bg-emerald-500/15 px-4 py-1.5 text-xs text-emerald-200 transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  <GitPullRequest className="size-3.5" />
                  {saving ? "Opening dead-drop PR…" : "Propose config PR"}
                </button>
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
