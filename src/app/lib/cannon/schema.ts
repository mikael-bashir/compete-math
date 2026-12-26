import { z } from "zod";

export const CANNON_CAPS = {
  maxConcurrentSources: 1,
  maxDailyDispatches: 2,
  maxHeavySwapGb: 64,
  maxPartsSize: 500,
  maxOnlyModules: 200,
  maxRetryNonce: 1000,
  userDailyRequests: 2,
  globalDailyRequests: 10,
} as const;

export const ALLOWED_OSI_LICENSES = new Set([
  "Apache-2.0",
  "MIT",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "ISC",
  "Unlicense",
  "MPL-2.0",
]);

export type SessionLike =
  | {
      user?: {
        id?: string | null;
        email?: string | null;
        username?: string | null;
      } | null;
    }
  | null
  | undefined;

function parseAllowlist(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.length > 0),
  );
}

/**
 * Fail-closed maintainer gate: returns true ONLY when the signed-in user's
 * email or username explicitly matches CANNON_ADMIN_EMAILS or
 * CANNON_ADMIN_USERNAMES. When neither env var is configured, nobody gets
 * maintainer access.
 */
export function isCannonMaintainer(
  session: SessionLike,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const user = session?.user;
  if (!user) return false;

  const allowedEmails = parseAllowlist(env.CANNON_ADMIN_EMAILS);
  const allowedUsernames = parseAllowlist(env.CANNON_ADMIN_USERNAMES);
  if (allowedEmails.size === 0 && allowedUsernames.size === 0) {
    return false;
  }

  const email = user.email?.trim().toLowerCase() ?? "";
  const username = user.username?.trim().toLowerCase() ?? "";

  if (email.length > 0 && allowedEmails.has(email)) return true;
  if (username.length > 0 && allowedUsernames.has(username)) return true;
  return false;
}

export function isSignedInUser(session: SessionLike): boolean {
  const user = session?.user;
  if (!user) return false;
  return Boolean(
    (user.id && user.id.trim()) ||
      (user.username && user.username.trim()) ||
      (user.email && user.email.trim()),
  );
}

const SOURCE_KEY_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const COMMIT_HEX_RE = /^[0-9a-f]{40}$/;
const LEAN_MODULE_RE = /^[A-Za-z_«][A-Za-z0-9_.'«»]*$/;
const LEAN_ROOT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_SUBDIR_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const GITHUB_REPO_URL_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GITHUB_COMPARE_URL_RE =
  /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/compare\/[0-9a-f]{7,40}\.{2,3}[0-9a-f]{7,40}$/;

export const sourceOptionsSchema = z
  .object({
    frugal_fallback: z.enum(["off", "auto", "always"]).optional(),
    per_module_export: z.enum(["off", "shadow", "on", "only"]).optional(),
    split_check: z.enum(["off", "shadow", "auto", "always"]).optional(),
    heavy_swap_gb: z.number().int().min(0).max(CANNON_CAPS.maxHeavySwapGb).optional(),
    parts_size: z.number().int().min(1).max(CANNON_CAPS.maxPartsSize).optional(),
    only_modules: z
      .array(z.string().min(1).max(200).regex(LEAN_MODULE_RE))
      .max(CANNON_CAPS.maxOnlyModules)
      .optional(),
  })
  .strict();

export const librarySourceEntrySchema = z
  .object({
    kind: z.literal("library"),
    enabled: z.boolean(),
    target: z.enum(["sandbox", "prod"]).optional(),
    commit: z.string().regex(COMMIT_HEX_RE),
    retry_nonce: z.number().int().min(0).max(CANNON_CAPS.maxRetryNonce).optional(),
    options: sourceOptionsSchema.optional(),
    _comment: z.string().max(500).optional(),
  })
  .strict();

export const selfBumpEntrySchema = z
  .object({
    kind: z.literal("self-bump"),
    enabled: z.literal(false),
    _comment: z.string().max(500).optional(),
  })
  .strict();

export const sourceEntrySchema = z.discriminatedUnion("kind", [
  librarySourceEntrySchema,
  selfBumpEntrySchema,
]);

export const intakeGlobalReadSchema = z
  .object({
    paused: z.boolean(),
    max_concurrent_sources: z.number().int().min(1).max(2),
    max_daily_dispatches: z.number().int().min(1).max(CANNON_CAPS.maxDailyDispatches),
    default_target: z.enum(["sandbox", "prod"]),
  })
  .strict();

export const intakeConfigReadSchema = z
  .object({
    version: z.literal(1),
    global: intakeGlobalReadSchema,
    sources: z.record(z.string().regex(SOURCE_KEY_RE), sourceEntrySchema),
  })
  .strict();

export const intakeConfigWriteSchema = z
  .object({
    version: z.literal(1),
    global: z
      .object({
        paused: z.boolean(),
        max_concurrent_sources: z
          .number()
          .int()
          .min(1)
          .max(CANNON_CAPS.maxConcurrentSources),
        max_daily_dispatches: z
          .number()
          .int()
          .min(1)
          .max(CANNON_CAPS.maxDailyDispatches),
        default_target: z.enum(["sandbox", "prod"]),
      })
      .strict(),
    sources: z.record(z.string().regex(SOURCE_KEY_RE), sourceEntrySchema),
  })
  .strict();

export type SourceOptions = z.infer<typeof sourceOptionsSchema>;
export type LibrarySourceEntry = z.infer<typeof librarySourceEntrySchema>;
export type SelfBumpEntry = z.infer<typeof selfBumpEntrySchema>;
export type SourceEntry = z.infer<typeof sourceEntrySchema>;
export type IntakeConfig = z.infer<typeof intakeConfigReadSchema>;

export const sourceUpdateInfoSchema = z
  .object({
    key: z.string().regex(SOURCE_KEY_RE),
    label: z.string().min(1).max(160),
    repo: z.string().regex(GITHUB_REPO_URL_RE),
    registered_commit: z.string().regex(COMMIT_HEX_RE),
    latest_commit: z.string().regex(COMMIT_HEX_RE),
    commits_ahead: z.number().int().min(1),
    files_changed: z.number().int().min(0),
    lean_files_changed: z.number().int().min(0),
    lean_additions: z.number().int().min(0),
    lean_deletions: z.number().int().min(0),
    registered_toolchain: z.string().max(120).nullable().optional(),
    latest_toolchain: z.string().max(120).nullable().optional(),
    toolchain_changed: z.boolean().default(false),
    current_theorems: z.number().int().min(0).nullable().optional(),
    latest_theorems: z.number().int().min(0),
    theorem_delta: z.number().int().nullable().optional(),
    sorry_declarations: z.number().int().min(0),
    sorry_ratio: z.number().min(0).max(1),
    lean_files: z.number().int().min(0),
    licence: z.string().max(64).nullable().optional(),
    roots: z.array(z.string().min(1).max(120)).max(256).default([]),
    subdir: z.string().max(120).nullable().optional(),
    stars: z.number().int().min(0).default(0),
    pushed_at: z.string().max(64).nullable().optional(),
    scan_mode: z.enum(["archive", "tree", "github_tree"]).default("archive"),
    sampled_files: z.number().int().min(0).nullable().optional(),
    in_tengoku_main: z.boolean().default(false),
    meets_criteria: z.boolean(),
    reasons: z.array(z.string().min(1).max(200)).max(10),
    compare_url: z.string().regex(GITHUB_COMPARE_URL_RE).nullable().optional(),
    checked_at: z.string().max(64).nullable().optional(),
  })
  .strict();

export const updatesCatalogReadSchema = z
  .object({
    version: z.literal(1),
    generated_at: z.string().min(1).max(64),
    updates: z.record(z.string().regex(SOURCE_KEY_RE), sourceUpdateInfoSchema),
  })
  .strict();

export const proposeSourceUpdateInputSchema = z
  .object({
    key: z.string().trim().regex(SOURCE_KEY_RE, "Invalid source key"),
    targetCommit: z
      .string()
      .trim()
      .toLowerCase()
      .regex(COMMIT_HEX_RE, "targetCommit must be a 40-character hex SHA"),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export type SourceUpdateInfo = z.infer<typeof sourceUpdateInfoSchema>;
export type UpdatesCatalog = z.infer<typeof updatesCatalogReadSchema>;
export type ProposeSourceUpdateInput = z.infer<typeof proposeSourceUpdateInputSchema>;

export interface RegisteredSourceInfo {
  key: string;
  label: string;
  repo: string;
  commit: string;
  toolchain: string;
  roots: string[];
  subdir?: string;
  licence?: string;
  /** True when the library has actually been processed into `tengoku` (`data/intake` or `data/trusted`). */
  inTengokuMain: boolean;
  /** True when the key is registered in `competemath/tengoku/schemas/sources.json` (`corpora`). */
  inTengokuRegistry?: boolean;
  /** Significant, criteria-compliant upstream upgrade detected by OSINT for this registered commit. */
  update?: SourceUpdateInfo;
}

/**
 * Defense-in-depth sanitizer: strips `retry_nonce` and `self-bump` entries from
 * an untrusted payload when `!isMaintainer` (preserving any existing baseline
 * `retry_nonce` / disabled `self-bump` placeholder).
 */
export function stripPrivilegedCannonFields(
  rawPayload: unknown,
  baseline?: IntakeConfig | null,
): unknown {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return rawPayload;
  }
  const clone = structuredClone(rawPayload) as Record<string, unknown>;
  const rawSources = clone.sources;
  if (!rawSources || typeof rawSources !== "object" || Array.isArray(rawSources)) {
    return clone;
  }
  const nextSources: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(rawSources as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      nextSources[key] = entry;
      continue;
    }
    const obj = { ...(entry as Record<string, unknown>) };
    if (obj.kind === "self-bump") {
      // Non-maintainer requests cannot introduce or modify self-bump entries.
      const baseSelf = baseline?.sources[key];
      if (baseSelf && baseSelf.kind === "self-bump") {
        nextSources[key] = structuredClone(baseSelf);
      }
      continue;
    }
    delete obj.retry_nonce;
    const baseEntry = baseline?.sources[key];
    if (baseEntry && baseEntry.kind === "library" && baseEntry.retry_nonce !== undefined) {
      obj.retry_nonce = baseEntry.retry_nonce;
    }
    nextSources[key] = obj;
  }
  clone.sources = nextSources;
  return clone;
}

export type ConfigValidationResult =
  | { ok: true; config: IntakeConfig }
  | { ok: false; status: 400 | 403; error: string };

export function validateCannonConfigSubmission(params: {
  payload: unknown;
  currentIntake?: IntakeConfig | null;
  registeredSources: ReadonlyMap<string, RegisteredSourceInfo>;
  isMaintainer: boolean;
}): ConfigValidationResult {
  const { payload, currentIntake, registeredSources, isMaintainer } = params;
  if (!isMaintainer) {
    return {
      ok: false,
      status: 403,
      error: "Maintainer authorization is required to modify cannon configuration.",
    };
  }

  const parsed = intakeConfigWriteSchema.safeParse(payload);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where = first?.path?.length ? `${first.path.join(".")}: ` : "";
    return {
      ok: false,
      status: 400,
      error: `Invalid intake configuration (${where}${first?.message ?? "schema violation"})`,
    };
  }

  const config = parsed.data;
  for (const [key, entry] of Object.entries(config.sources)) {
    if (!SOURCE_KEY_RE.test(key)) {
      return { ok: false, status: 400, error: `Invalid source key '${key}'.` };
    }
    if (entry.kind === "self-bump") {
      if (entry.enabled !== false) {
        return {
          ok: false,
          status: 400,
          error: "self-bump is reserved and must remain disabled.",
        };
      }
      continue;
    }
    const reg = registeredSources.get(key);
    if (!reg) {
      return {
        ok: false,
        status: 400,
        error: `Source '${key}' is not in the signed registered source catalog.`,
      };
    }
    if (reg.commit && entry.commit !== reg.commit) {
      return {
        ok: false,
        status: 400,
        error: `Source '${key}' commit must match registered commit ${reg.commit}.`,
      };
    }
    const prev = currentIntake?.sources[key];
    if (
      prev &&
      prev.kind === "library" &&
      typeof prev.retry_nonce === "number" &&
      typeof entry.retry_nonce === "number" &&
      entry.retry_nonce < prev.retry_nonce
    ) {
      return {
        ok: false,
        status: 400,
        error: `Source '${key}' retry_nonce cannot decrease (${entry.retry_nonce} < ${prev.retry_nonce}).`,
      };
    }
  }

  return { ok: true, config };
}

export interface ParsedGitHubRepo {
  owner: string;
  repo: string;
  canonicalUrl: string;
}

const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;

export function parseGitHubRepoUrl(raw: string): ParsedGitHubRepo | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  if (u.hostname !== "github.com" && u.hostname !== "www.github.com") return null;
  if (u.username || u.password || u.port || u.search || u.hash) return null;

  const parts = u.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts.length !== 2) return null;

  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, "");
  if (!owner || !repo || repo === "." || repo === "..") return null;
  if (!GITHUB_OWNER_RE.test(owner) || !GITHUB_REPO_RE.test(repo)) return null;

  return {
    owner,
    repo,
    canonicalUrl: `https://github.com/${owner}/${repo}`,
  };
}

export function deriveSourceKey(repo: string): string {
  const slug = repo
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return slug || "lean-library";
}

export const registerSourceInputSchema = z
  .object({
    repoUrl: z.string().trim().min(1).max(300),
    key: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9-]{1,48}$/, "Key must be lowercase letters, digits, or hyphens")
      .optional(),
    label: z.string().trim().min(1).max(120).optional(),
    subdir: z
      .string()
      .trim()
      .max(120)
      .refine(
        (val) =>
          val === "" ||
          (SAFE_SUBDIR_RE.test(val) &&
            !val.split("/").some((seg) => seg === "." || seg === "..")),
        "subdir must be a clean relative path",
      )
      .optional(),
    roots: z
      .array(
        z
          .string()
          .trim()
          .regex(LEAN_ROOT_RE, "Each root must be a valid top-level Lean module identifier"),
      )
      .min(1)
      .max(16),
    notes: z.string().trim().max(500).optional(),
  })
  .strict();

export interface NormalizedRegistrationRequest {
  owner: string;
  repo: string;
  repoUrl: string;
  key: string;
  label: string;
  subdir?: string;
  roots: string[];
  notes?: string;
}

export function parseRegistrationRequest(
  raw: unknown,
): { ok: true; data: NormalizedRegistrationRequest } | { ok: false; error: string } {
  const parsed = registerSourceInputSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
    return { ok: false, error: `${where}${issue?.message ?? "Invalid request payload"}` };
  }

  const gh = parseGitHubRepoUrl(parsed.data.repoUrl);
  if (!gh) {
    return {
      ok: false,
      error: "repoUrl must be a direct https://github.com/<owner>/<repo> URL.",
    };
  }

  const key = parsed.data.key ?? deriveSourceKey(gh.repo);
  if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(key)) {
    return { ok: false, error: "Derived source key is invalid; please specify a valid key." };
  }

  const dedupRoots = Array.from(new Set(parsed.data.roots));
  const subdir = parsed.data.subdir && parsed.data.subdir.length > 0 ? parsed.data.subdir : undefined;

  return {
    ok: true,
    data: {
      owner: gh.owner,
      repo: gh.repo,
      repoUrl: gh.canonicalUrl,
      key,
      label: parsed.data.label ?? gh.repo,
      subdir,
      roots: dedupRoots,
      notes: parsed.data.notes && parsed.data.notes.length > 0 ? parsed.data.notes : undefined,
    },
  };
}
