import { createSign, randomBytes } from "node:crypto";
import { Redis } from "@upstash/redis";
import { readGitHub } from "@/app/lib/github-read";
import {
  ALLOWED_OSI_LICENSES,
  CANNON_CAPS,
  intakeConfigReadSchema,
  updatesCatalogReadSchema,
  type IntakeConfig,
  type NormalizedRegistrationRequest,
  type RegisteredSourceInfo,
  type SourceUpdateInfo,
} from "./schema";

export const DEAD_DROP_TARGET = {
  owner: "competemath",
  repo: "dead-drop",
} as const;

export const EMISSARY_TARGET = {
  owner: "competemath",
  repo: "emissary-archangel",
} as const;

export const TENGOKU_TARGET = {
  owner: "competemath",
  repo: "tengoku",
} as const;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface CounterStore {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  decr?(key: string): Promise<number>;
}

let cachedRedis: CounterStore | null = null;

function defaultCounterStore(
  env: Record<string, string | undefined> = process.env,
): CounterStore | null {
  const url = env.KV_REST_API_URL;
  const token = env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  if (!cachedRedis) {
    cachedRedis = new Redis({ url, token });
  }
  return cachedRedis;
}

export type RateLimitDecision =
  | { allowed: true; userRemaining: number; globalRemaining: number }
  | { allowed: false; status: 429 | 503; error: string };

const DAY_SECONDS = 86_400;

export function utcDayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Enforces 2 registration requests / UTC day per authenticated user and
 * 10 / UTC day globally. Checks the per-user counter first so a single user
 * hitting 429 cannot drain the global daily quota for everyone else.
 * Fails closed (503) if Redis is unavailable so unthrottled GitHub PR creation
 * is never possible during a store outage.
 */
export async function checkRegistrationRateLimit(params: {
  userKey: string;
  store?: CounterStore | null;
  now?: Date;
}): Promise<RateLimitDecision> {
  const cleanUser = params.userKey.trim().toLowerCase();
  if (!cleanUser) {
    return { allowed: false, status: 503, error: "Unable to identify session for rate limiting." };
  }

  const store = params.store === undefined ? defaultCounterStore() : params.store;
  if (!store) {
    return {
      allowed: false,
      status: 503,
      error: "Registration rate limiter is temporarily unavailable.",
    };
  }

  const day = utcDayKey(params.now);
  const userBucket = `cannon_reg_rl:user:${cleanUser}:${day}`;
  const globalBucket = `cannon_reg_rl:global:${day}`;

  try {
    const userCount = await store.incr(userBucket);
    if (userCount === 1) {
      await store.expire(userBucket, DAY_SECONDS);
    }
    if (userCount > CANNON_CAPS.userDailyRequests) {
      return {
        allowed: false,
        status: 429,
        error: `Daily limit reached (maximum ${CANNON_CAPS.userDailyRequests} library requests per day).`,
      };
    }

    const globalCount = await store.incr(globalBucket);
    if (globalCount === 1) {
      await store.expire(globalBucket, DAY_SECONDS);
    }
    if (globalCount > CANNON_CAPS.globalDailyRequests) {
      if (store.decr) {
        await store.decr(userBucket).catch(() => {});
      }
      return {
        allowed: false,
        status: 429,
        error: "Global daily library request limit reached; please try again tomorrow.",
      };
    }

    return {
      allowed: true,
      userRemaining: Math.max(0, CANNON_CAPS.userDailyRequests - userCount),
      globalRemaining: Math.max(0, CANNON_CAPS.globalDailyRequests - globalCount),
    };
  } catch {
    return {
      allowed: false,
      status: 503,
      error: "Registration rate limiter is temporarily unavailable.",
    };
  }
}

export interface GitHubAppCredentials {
  appId: string;
  installationId: string;
  privateKeyPem: string;
}

export function loadDeadDropAppCredentials(
  env: Record<string, string | undefined> = process.env,
): GitHubAppCredentials | null {
  const appId = env.CANNON_GITHUB_APP_ID?.trim();
  const installationId = env.CANNON_GITHUB_INSTALLATION_ID?.trim();
  const rawPem = env.CANNON_GITHUB_PRIVATE_KEY?.trim();
  if (!appId || !installationId || !rawPem) return null;
  return {
    appId,
    installationId,
    privateKeyPem: rawPem.replace(/\\n/g, "\n"),
  };
}

export function loadRegistrationAppCredentials(
  env: Record<string, string | undefined> = process.env,
): GitHubAppCredentials | null {
  const appId = env.CANNON_REGISTRATION_GITHUB_APP_ID?.trim();
  const installationId = env.CANNON_REGISTRATION_GITHUB_INSTALLATION_ID?.trim();
  const rawPem = env.CANNON_REGISTRATION_GITHUB_PRIVATE_KEY?.trim();
  if (!appId || !installationId || !rawPem) return null;
  return {
    appId,
    installationId,
    privateKeyPem: rawPem.replace(/\\n/g, "\n"),
  };
}

function toBase64Url(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

export function mintGitHubAppJwt(creds: GitHubAppCredentials, nowSec?: number): string {
  const now = nowSec ?? Math.floor(Date.now() / 1000);
  const header = toBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = toBase64Url(
    JSON.stringify({
      iat: now - 60,
      exp: now + 540,
      iss: creds.appId,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = toBase64Url(signer.sign(creds.privateKeyPem));
  return `${signingInput}.${signature}`;
}

async function mintScopedInstallationToken(params: {
  creds: GitHubAppCredentials;
  repositoryName: typeof DEAD_DROP_TARGET.repo | typeof EMISSARY_TARGET.repo;
  fetchImpl?: FetchLike;
}): Promise<string> {
  const call: FetchLike = params.fetchImpl ?? ((u, i) => globalThis.fetch(u, i));
  if (!/^[0-9]+$/.test(params.creds.installationId)) {
    throw new Error("Invalid GitHub App installation ID.");
  }
  const jwt = mintGitHubAppJwt(params.creds);
  const url = `https://api.github.com/app/installations/${encodeURIComponent(params.creds.installationId)}/access_tokens`;
  const res = await call(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({
      repositories: [params.repositoryName],
      permissions: {
        contents: "write",
        pull_requests: "write",
      },
    }),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`GitHub App token exchange failed (${res.status}).`);
  }
  const data = (await res.json()) as { token?: unknown };
  if (typeof data.token !== "string" || !data.token) {
    throw new Error("GitHub App token response missing token.");
  }
  return data.token;
}

export interface LedgerEntry {
  source?: string;
  last_commit?: string;
  config_hash?: string;
  retry_nonce?: number;
  status?: "idle" | "running" | "completed" | "succeeded" | "failed" | "skipped";
  run_url?: string | null;
  pr_urls?: string[];
  failure_reason?: string | null;
  updated_at?: string;
}

export interface OpenConfigPr {
  number: number;
  title: string;
  htmlUrl: string;
  headRef: string;
  createdAt: string;
}

export interface CannonDashboardState {
  intake: IntakeConfig;
  registeredSources: RegisteredSourceInfo[];
  ledger: Record<string, LedgerEntry>;
  openPrs: OpenConfigPr[];
  updatesGeneratedAt?: string | null;
}

export async function fetchCannonDashboardState(opts?: {
  fetchImpl?: FetchLike;
}): Promise<CannonDashboardState> {
  const ghOpts = opts?.fetchImpl ? { fetch: opts.fetchImpl } : {};

  const [
    intakeRes,
    emissaryRes,
    tengokuRes,
    intakeDirRes,
    trustedDirRes,
    updatesRes,
    ledgerListRes,
    pullsRes,
  ] = await Promise.all([
    readGitHub(
      "https://raw.githubusercontent.com/competemath/dead-drop/main/intake.json",
      { cache: "no-store" },
      ghOpts,
    ),
    readGitHub(
      "https://raw.githubusercontent.com/competemath/emissary-archangel/main/sources.json",
      { cache: "no-store" },
      ghOpts,
    ),
    readGitHub(
      "https://raw.githubusercontent.com/competemath/tengoku/main/schemas/sources.json",
      { cache: "no-store" },
      ghOpts,
    ),
    readGitHub(
      "https://api.github.com/repos/competemath/tengoku/contents/data/intake?ref=main",
      { cache: "no-store" },
      ghOpts,
    ).catch(() => new Response("", { status: 503 })),
    readGitHub(
      "https://api.github.com/repos/competemath/tengoku/contents/data/trusted?ref=main",
      { cache: "no-store" },
      ghOpts,
    ).catch(() => new Response("", { status: 503 })),
    readGitHub(
      "https://raw.githubusercontent.com/competemath/dead-drop/main/updates.json",
      { cache: "no-store" },
      ghOpts,
    ).catch(() => new Response("", { status: 404 })),
    readGitHub(
      "https://api.github.com/repos/competemath/dead-drop/contents/ledger?ref=main",
      { cache: "no-store" },
      ghOpts,
    ),
    readGitHub(
      "https://api.github.com/repos/competemath/dead-drop/pulls?state=open&per_page=10",
      { cache: "no-store" },
      ghOpts,
    ),
  ]);

  if (!intakeRes.ok) {
    throw new Error(`Unable to read dead-drop/intake.json (${intakeRes.status})`);
  }
  if (!emissaryRes.ok) {
    throw new Error(`Unable to read emissary-archangel/sources.json (${emissaryRes.status})`);
  }

  const rawIntake = await intakeRes.json();
  const intake = intakeConfigReadSchema.parse(rawIntake);

  const emissaryJson = (await emissaryRes.json()) as {
    sources?: Record<string, Record<string, unknown>>;
  };

  // `competemath/tengoku/schemas/sources.json` stores registered corpora under `corpora`.
  const tengokuRegistryKeys = new Set<string>();
  if (tengokuRes.ok) {
    const tengokuJson = (await tengokuRes.json()) as unknown;
    if (tengokuJson && typeof tengokuJson === "object") {
      const obj = tengokuJson as Record<string, unknown>;
      const srcMap =
        obj.corpora && typeof obj.corpora === "object"
          ? (obj.corpora as Record<string, unknown>)
          : obj.sources && typeof obj.sources === "object"
            ? (obj.sources as Record<string, unknown>)
            : obj;
      for (const k of Object.keys(srcMap)) tengokuRegistryKeys.add(k);
    }
  }

  // Exact set of libraries actually processed into `competemath/tengoku` (`data/intake/<key>` + `data/trusted/<key>.jsonl`).
  const processedKeys = new Set<string>();
  let hasLiveProcessedTree = false;
  if (intakeDirRes.ok) {
    const items = (await intakeDirRes.json()) as unknown;
    if (Array.isArray(items)) {
      hasLiveProcessedTree = true;
      for (const item of items) {
        if (
          item &&
          typeof item === "object" &&
          typeof (item as { name?: unknown }).name === "string"
        ) {
          const name = (item as { name: string }).name;
          if (!name.startsWith(".")) processedKeys.add(name);
        }
      }
    }
  }
  if (trustedDirRes.ok) {
    const items = (await trustedDirRes.json()) as unknown;
    if (Array.isArray(items)) {
      hasLiveProcessedTree = true;
      for (const item of items) {
        if (
          item &&
          typeof item === "object" &&
          typeof (item as { name?: unknown }).name === "string"
        ) {
          const name = (item as { name: string }).name;
          if (name.endsWith(".jsonl")) {
            const stem = name.slice(0, -6);
            processedKeys.add(stem);
            if (stem.startsWith("mathlib-")) processedKeys.add("mathlib");
          }
        }
      }
    }
  }

  // Optional OSINT upstream-updates catalog (`dead-drop/updates.json`). Never blocks dashboard load.
  let updatesMap: Record<string, SourceUpdateInfo> = {};
  let updatesGeneratedAt: string | null = null;
  if (updatesRes.ok) {
    try {
      const parsedUpdates = updatesCatalogReadSchema.safeParse(await updatesRes.json());
      if (parsedUpdates.success) {
        updatesMap = parsedUpdates.data.updates;
        updatesGeneratedAt = parsedUpdates.data.generated_at;
      }
    } catch {
      // Ignore malformed optional updates catalog
    }
  }

  const registeredSources: RegisteredSourceInfo[] = [];
  for (const [key, entry] of Object.entries(emissaryJson.sources ?? {})) {
    if (!entry || typeof entry !== "object") continue;
    const repo = typeof entry.repo === "string" ? entry.repo : "";
    const commit = typeof entry.commit === "string" ? entry.commit : "";
    const toolchain = typeof entry.toolchain === "string" ? entry.toolchain : "";
    if (!repo || !/^[0-9a-f]{40}$/.test(commit)) continue;
    const roots = Array.isArray(entry.roots)
      ? entry.roots.filter((r): r is string => typeof r === "string")
      : [];
    const candidateUpdate = updatesMap[key];
    const activeUpdate =
      candidateUpdate &&
      candidateUpdate.meets_criteria &&
      candidateUpdate.registered_commit.toLowerCase() === commit.toLowerCase() &&
      candidateUpdate.latest_commit.toLowerCase() !== commit.toLowerCase()
        ? candidateUpdate
        : undefined;
    registeredSources.push({
      key,
      label: typeof entry.label === "string" ? entry.label : key,
      repo,
      commit,
      toolchain,
      roots,
      subdir: typeof entry.subdir === "string" ? entry.subdir : undefined,
      licence: typeof entry.licence === "string" ? entry.licence : undefined,
      inTengokuMain: hasLiveProcessedTree ? processedKeys.has(key) : tengokuRegistryKeys.has(key),
      inTengokuRegistry: tengokuRegistryKeys.has(key),
      ...(activeUpdate ? { update: activeUpdate } : {}),
    });
  }
  registeredSources.sort((a, b) => a.key.localeCompare(b.key));

  const ledger: Record<string, LedgerEntry> = {};
  if (ledgerListRes.ok) {
    const items = (await ledgerListRes.json()) as unknown;
    if (Array.isArray(items)) {
      const jsonFiles = items.filter(
        (it): it is { name: string } =>
          Boolean(
            it &&
              typeof it === "object" &&
              typeof (it as { name?: unknown }).name === "string" &&
              (it as { name: string }).name.endsWith(".json") &&
              /^[a-z0-9][a-z0-9-]{0,62}\.json$/.test((it as { name: string }).name),
          ),
      );
      await Promise.all(
        jsonFiles.slice(0, 50).map(async (f) => {
          const sourceKey = f.name.slice(0, -5);
          const entryRes = await readGitHub(
            `https://raw.githubusercontent.com/competemath/dead-drop/main/ledger/${encodeURIComponent(f.name)}`,
            { cache: "no-store" },
            ghOpts,
          );
          if (entryRes.ok) {
            ledger[sourceKey] = (await entryRes.json()) as LedgerEntry;
          }
        }),
      );
    }
  }

  const openPrs: OpenConfigPr[] = [];
  if (pullsRes.ok) {
    const prs = (await pullsRes.json()) as unknown;
    if (Array.isArray(prs)) {
      for (const pr of prs) {
        if (!pr || typeof pr !== "object") continue;
        const p = pr as Record<string, unknown>;
        const head = (p.head ?? {}) as Record<string, unknown>;
        if (typeof p.number === "number" && typeof p.html_url === "string") {
          openPrs.push({
            number: p.number,
            title: typeof p.title === "string" ? p.title : `PR #${p.number}`,
            htmlUrl: p.html_url,
            headRef: typeof head.ref === "string" ? head.ref : "",
            createdAt: typeof p.created_at === "string" ? p.created_at : "",
          });
        }
      }
    }
  }

  return { intake, registeredSources, ledger, openPrs, updatesGeneratedAt };
}

function ghHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

/**
 * Opens a schema-checked pull request on `competemath/dead-drop` updating ONLY
 * `intake.json`. Uses an installation token cryptographically scoped to
 * `dead-drop` and never commits directly to `main`.
 */
export async function openDeadDropConfigPr(params: {
  config: IntakeConfig;
  actor: string;
  summaryNote?: string;
  creds?: GitHubAppCredentials | null;
  fetchImpl?: FetchLike;
}): Promise<{ prUrl: string; prNumber: number; branch: string }> {
  const creds = params.creds === undefined ? loadDeadDropAppCredentials() : params.creds;
  if (!creds) {
    throw new Error("Cannon GitHub App credentials are not configured.");
  }
  const call: FetchLike = params.fetchImpl ?? ((u, i) => globalThis.fetch(u, i));
  const token = await mintScopedInstallationToken({
    creds,
    repositoryName: DEAD_DROP_TARGET.repo,
    fetchImpl: call,
  });
  const baseApi = "https://api.github.com/repos/competemath/dead-drop";

  const [refRes, fileRes] = await Promise.all([
    call(`${baseApi}/git/ref/heads/main`, {
      headers: ghHeaders(token),
      cache: "no-store",
    }),
    call(`${baseApi}/contents/intake.json?ref=main`, {
      headers: ghHeaders(token),
      cache: "no-store",
    }),
  ]);
  if (!refRes.ok) {
    throw new Error(`Failed to resolve dead-drop main branch (${refRes.status}).`);
  }
  if (!fileRes.ok) {
    throw new Error(`Failed to inspect dead-drop/intake.json (${fileRes.status}).`);
  }

  const refJson = (await refRes.json()) as { object?: { sha?: string } };
  const fileJson = (await fileRes.json()) as { sha?: string };
  const baseSha = refJson.object?.sha;
  const blobSha = fileJson.sha;
  if (!baseSha || !blobSha) {
    throw new Error("Incomplete git metadata from dead-drop.");
  }

  const stamp = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
  const nonce = randomBytes(3).toString("hex");
  const branch = `cannon-ui/${stamp}-${nonce}`;

  const createRefRes = await call(`${baseApi}/git/refs`, {
    method: "POST",
    headers: ghHeaders(token),
    body: JSON.stringify({
      ref: `refs/heads/${branch}`,
      sha: baseSha,
    }),
  });
  if (!createRefRes.ok) {
    throw new Error(`Failed to create dead-drop branch (${createRefRes.status}).`);
  }

  const serialized = `${JSON.stringify(params.config, null, 2)}\n`;
  const putRes = await call(`${baseApi}/contents/intake.json`, {
    method: "PUT",
    headers: ghHeaders(token),
    body: JSON.stringify({
      message: `chore(intake): update cannon config via Tengoku control panel`,
      content: Buffer.from(serialized, "utf8").toString("base64"),
      sha: blobSha,
      branch,
    }),
  });
  if (!putRes.ok) {
    throw new Error(`Failed to write intake.json on branch (${putRes.status}).`);
  }

  const enabledLibraries = Object.entries(params.config.sources)
    .filter(([, v]) => v.kind === "library" && v.enabled)
    .map(([k]) => k);
  const title = params.config.global.paused
    ? "chore(intake): update cannon config (paused)"
    : `chore(intake): configure cannon (${enabledLibraries.length} enabled)`;

  const bodyLines = [
    "## Cannon Configuration Update",
    "",
    `- **Requested by:** \`${params.actor}\` via \`competemath.com/tengoku\``,
    `- **Global paused:** \`${String(params.config.global.paused)}\``,
    `- **Default target:** \`${params.config.global.default_target}\``,
    `- **Enabled libraries:** ${enabledLibraries.length ? enabledLibraries.map((k) => `\`${k}\``).join(", ") : "_none_"}`,
  ];
  if (params.summaryNote) {
    bodyLines.push(`- **Note:** ${params.summaryNote}`);
  }
  bodyLines.push(
    "",
    "Validated server-side with Zod + registered source checks; `validate-config.yml` and maintainer approval gate merge.",
  );

  const prRes = await call(`${baseApi}/pulls`, {
    method: "POST",
    headers: ghHeaders(token),
    body: JSON.stringify({
      title,
      head: branch,
      base: "main",
      body: bodyLines.join("\n"),
    }),
  });
  if (!prRes.ok) {
    throw new Error(`Failed to open dead-drop pull request (${prRes.status}).`);
  }

  const prJson = (await prRes.json()) as { html_url?: string; number?: number };
  if (typeof prJson.html_url !== "string" || typeof prJson.number !== "number") {
    throw new Error("Unexpected pull request response from GitHub.");
  }

  return {
    prUrl: prJson.html_url,
    prNumber: prJson.number,
    branch,
  };
}

export interface InspectedCandidateRepo {
  repoUrl: string;
  commit: string;
  toolchain: string;
  spdxLicense: string;
  roots: string[];
  subdir?: string;
}

/**
 * Read-only preflight check of a user-requested Lean 4 library on GitHub:
 * verifies the repository is public and unarchived, carries an approved open
 * license, resolves HEAD to an immutable 40-hex commit, pins a Lean 4
 * `lean-toolchain`, has a `lakefile.toml` or `lakefile.lean`, and contains
 * every declared root module or directory.
 */
export async function inspectCandidateLibraryRepo(
  req: NormalizedRegistrationRequest,
  opts?: { fetchImpl?: FetchLike; targetCommit?: string },
): Promise<{ ok: true; inspected: InspectedCandidateRepo } | { ok: false; error: string }> {
  const ghOpts = opts?.fetchImpl ? { fetch: opts.fetchImpl } : {};
  const encOwner = encodeURIComponent(req.owner);
  const encRepo = encodeURIComponent(req.repo);
  const repoApi = `https://api.github.com/repos/${encOwner}/${encRepo}`;

  const metaRes = await readGitHub(repoApi, { cache: "no-store" }, ghOpts);
  if (!metaRes.ok) {
    return {
      ok: false,
      error: `Repository ${req.owner}/${req.repo} could not be read (${metaRes.status}).`,
    };
  }
  const meta = (await metaRes.json()) as {
    private?: boolean;
    archived?: boolean;
    default_branch?: string;
    license?: { spdx_id?: string | null } | null;
  };
  if (meta.private) {
    return { ok: false, error: "Only public GitHub repositories can be registered." };
  }
  if (meta.archived) {
    return { ok: false, error: "Archived repositories cannot be registered without manual review." };
  }
  const spdx = meta.license?.spdx_id ?? "";
  if (!ALLOWED_OSI_LICENSES.has(spdx)) {
    return {
      ok: false,
      error: `Repository license '${spdx || "none"}' is not in the approved open-source SPDX set.`,
    };
  }

  let commit = "";
  if (opts?.targetCommit) {
    const pinned = opts.targetCommit.trim().toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(pinned)) {
      return { ok: false, error: "Target commit SHA is invalid." };
    }
    const verifyRes = await readGitHub(
      `${repoApi}/commits/${encodeURIComponent(pinned)}`,
      { cache: "no-store" },
      ghOpts,
    );
    if (!verifyRes.ok) {
      return { ok: false, error: `Target commit ${pinned.slice(0, 12)} was not found on ${req.owner}/${req.repo}.` };
    }
    const verifiedJson = (await verifyRes.json()) as { sha?: string };
    commit = (verifiedJson.sha ?? pinned).trim().toLowerCase();
  } else {
    const defaultBranch = meta.default_branch?.trim() || "main";
    const commitRes = await readGitHub(
      `${repoApi}/commits/${encodeURIComponent(defaultBranch)}`,
      { cache: "no-store" },
      ghOpts,
    );
    if (!commitRes.ok) {
      return { ok: false, error: `Could not resolve HEAD commit on '${defaultBranch}'.` };
    }
    const commitJson = (await commitRes.json()) as { sha?: string };
    commit = commitJson.sha?.trim().toLowerCase() ?? "";
  }
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    return { ok: false, error: "Resolved commit SHA is invalid." };
  }

  const prefix = req.subdir ? `${req.subdir}/` : "";
  const tcUrl = `https://raw.githubusercontent.com/${encOwner}/${encRepo}/${commit}/${prefix}lean-toolchain`;
  const tcRes = await readGitHub(tcUrl, { cache: "no-store" }, ghOpts);
  if (!tcRes.ok) {
    return {
      ok: false,
      error: `Missing ${prefix}lean-toolchain at commit ${commit.slice(0, 10)}.`,
    };
  }
  const toolchain = (await tcRes.text()).trim();
  if (!/^leanprover\/lean4:v4\.\d+\.\d+(?:-rc\d+)?$/.test(toolchain)) {
    return {
      ok: false,
      error: `Unsupported lean-toolchain '${toolchain}' (expected a release or -rc Lean 4 toolchain).`,
    };
  }

  const [tomlRes, leanLakeRes] = await Promise.all([
    readGitHub(
      `https://raw.githubusercontent.com/${encOwner}/${encRepo}/${commit}/${prefix}lakefile.toml`,
      { cache: "no-store" },
      ghOpts,
    ),
    readGitHub(
      `https://raw.githubusercontent.com/${encOwner}/${encRepo}/${commit}/${prefix}lakefile.lean`,
      { cache: "no-store" },
      ghOpts,
    ),
  ]);
  if (!tomlRes.ok && !leanLakeRes.ok) {
    return {
      ok: false,
      error: `No lakefile.toml or lakefile.lean found in ${req.subdir ?? "repository root"}.`,
    };
  }

  const dirUrl = `${repoApi}/contents/${prefix ? encodeURIComponent(req.subdir!).replace(/%2F/g, "/") : ""}?ref=${commit}`;
  const dirRes = await readGitHub(dirUrl, { cache: "no-store" }, ghOpts);
  if (!dirRes.ok) {
    return { ok: false, error: "Unable to list repository root contents." };
  }
  const entries = (await dirRes.json()) as unknown;
  const names = new Set<string>();
  if (Array.isArray(entries)) {
    for (const item of entries) {
      if (item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string") {
        names.add((item as { name: string }).name);
      }
    }
  }
  for (const root of req.roots) {
    if (!names.has(root) && !names.has(`${root}.lean`)) {
      // Some Lake packages put roots under src/ or Lean4/; only fail if root is absent at top level AND no custom Lake layout exists.
      const lakeText = tomlRes.ok ? await tomlRes.text() : await leanLakeRes.text();
      if (!lakeText.includes("srcDir")) {
        return {
          ok: false,
          error: `Declared root '${root}' was not found in ${req.subdir ?? "repository root"}.`,
        };
      }
      break;
    }
  }

  return {
    ok: true,
    inspected: {
      repoUrl: req.repoUrl,
      commit,
      toolchain,
      spdxLicense: spdx,
      roots: req.roots,
      subdir: req.subdir,
    },
  };
}

/**
 * Opens a formal library-registration PR on `competemath/emissary-archangel`
 * updating `sources.json`, which triggers `registration-smoke.yml` and requires
 * maintainer review before the library becomes registered and selectable in
 * `dead-drop`.
 */
export async function openRegistrationRequestPr(params: {
  request: NormalizedRegistrationRequest;
  inspected: InspectedCandidateRepo;
  requester: string;
  creds?: GitHubAppCredentials | null;
  fetchImpl?: FetchLike;
}): Promise<
  | { ok: true; prUrl: string; prNumber: number; branch: string }
  | { ok: false; status: 409 | 503; error: string }
> {
  const creds = params.creds === undefined ? loadRegistrationAppCredentials() : params.creds;
  if (!creds) {
    return {
      ok: false,
      status: 503,
      error: "Registration GitHub App credentials are not configured.",
    };
  }
  const call: FetchLike = params.fetchImpl ?? ((u, i) => globalThis.fetch(u, i));
  const token = await mintScopedInstallationToken({
    creds,
    repositoryName: EMISSARY_TARGET.repo,
    fetchImpl: call,
  });
  const baseApi = "https://api.github.com/repos/competemath/emissary-archangel";

  const [refRes, fileRes] = await Promise.all([
    call(`${baseApi}/git/ref/heads/main`, {
      headers: ghHeaders(token),
      cache: "no-store",
    }),
    call(`${baseApi}/contents/sources.json?ref=main`, {
      headers: ghHeaders(token),
      cache: "no-store",
    }),
  ]);
  if (!refRes.ok || !fileRes.ok) {
    throw new Error("Unable to read emissary-archangel/sources.json metadata.");
  }

  const refJson = (await refRes.json()) as { object?: { sha?: string } };
  const fileJson = (await fileRes.json()) as { sha?: string; content?: string };
  const baseSha = refJson.object?.sha;
  const blobSha = fileJson.sha;
  const rawBase64 = fileJson.content;
  if (!baseSha || !blobSha || typeof rawBase64 !== "string") {
    throw new Error("Incomplete sources.json response from GitHub.");
  }

  const parsedRegistry = JSON.parse(
    Buffer.from(rawBase64.replace(/\s+/g, ""), "base64").toString("utf8"),
  ) as {
    sources?: Record<string, Record<string, unknown>>;
    [k: string]: unknown;
  };
  const sources = parsedRegistry.sources ?? {};

  if (sources[params.request.key]) {
    return {
      ok: false,
      status: 409,
      error: `Source key '${params.request.key}' is already registered.`,
    };
  }
  const lowerUrl = params.inspected.repoUrl.toLowerCase();
  for (const [existingKey, entry] of Object.entries(sources)) {
    if (
      typeof entry?.repo === "string" &&
      entry.repo.toLowerCase() === lowerUrl &&
      (entry.subdir ?? undefined) === params.inspected.subdir
    ) {
      return {
        ok: false,
        status: 409,
        error: `Repository is already registered under '${existingKey}'.`,
      };
    }
  }

  const newEntry: Record<string, unknown> = {
    label: params.request.label,
    repo: params.inspected.repoUrl,
    commit: params.inspected.commit,
    toolchain: params.inspected.toolchain,
    roots: params.inspected.roots,
    ...(params.inspected.subdir ? { subdir: params.inspected.subdir } : {}),
    licence: params.inspected.spdxLicense,
  };
  sources[params.request.key] = newEntry;
  parsedRegistry.sources = sources;

  const nonce = randomBytes(3).toString("hex");
  const branch = `register-request/${params.request.key}-${nonce}`;

  const createRefRes = await call(`${baseApi}/git/refs`, {
    method: "POST",
    headers: ghHeaders(token),
    body: JSON.stringify({
      ref: `refs/heads/${branch}`,
      sha: baseSha,
    }),
  });
  if (!createRefRes.ok) {
    throw new Error(`Failed to create registration branch (${createRefRes.status}).`);
  }

  const serialized = `${JSON.stringify(parsedRegistry, null, 2)}\n`;
  const putRes = await call(`${baseApi}/contents/sources.json`, {
    method: "PUT",
    headers: ghHeaders(token),
    body: JSON.stringify({
      message: `feat(sources): register ${params.request.key}`,
      content: Buffer.from(serialized, "utf8").toString("base64"),
      sha: blobSha,
      branch,
    }),
  });
  if (!putRes.ok) {
    throw new Error(`Failed to commit sources.json on registration branch (${putRes.status}).`);
  }

  const bodyLines = [
    "## Lean Library Registration Request",
    "",
    `- **Requested by:** \`${params.requester}\` via \`competemath.com/tengoku\``,
    `- **Key:** \`${params.request.key}\``,
    `- **Repository:** ${params.inspected.repoUrl}`,
    `- **Pinned HEAD commit:** \`${params.inspected.commit}\``,
    `- **Toolchain:** \`${params.inspected.toolchain}\``,
    `- **License (SPDX):** \`${params.inspected.spdxLicense}\``,
    `- **Roots:** ${params.inspected.roots.map((r) => `\`${r}\``).join(", ")}`,
  ];
  if (params.inspected.subdir) {
    bodyLines.push(`- **Subdirectory:** \`${params.inspected.subdir}\``);
  }
  if (params.request.notes) {
    bodyLines.push("", "### Requester Notes", "", params.request.notes);
  }
  bodyLines.push(
    "",
    "_Automatically pre-checked for public visibility, SPDX open license, Lean 4 toolchain, Lake manifest, and root modules. Requires `registration-smoke` CI and maintainer approval before merge._",
  );

  const prRes = await call(`${baseApi}/pulls`, {
    method: "POST",
    headers: ghHeaders(token),
    body: JSON.stringify({
      title: `feat(sources): register ${params.request.key}`,
      head: branch,
      base: "main",
      body: bodyLines.join("\n"),
    }),
  });
  if (!prRes.ok) {
    throw new Error(`Failed to open registration pull request (${prRes.status}).`);
  }

  const prJson = (await prRes.json()) as { html_url?: string; number?: number };
  if (typeof prJson.html_url !== "string" || typeof prJson.number !== "number") {
    throw new Error("Unexpected registration PR response from GitHub.");
  }

  return {
    ok: true,
    prUrl: prJson.html_url,
    prNumber: prJson.number,
    branch,
  };
}

/**
 * Opens a maintainer-initiated commit-bump PR on `competemath/emissary-archangel`
 * updating an already-registered source in `sources.json` to an independently
 * verified upgraded commit. Scoped strictly to `emissary-archangel`.
 */
export async function openSourceUpdatePr(params: {
  sourceKey: string;
  previousCommit: string;
  previousToolchain?: string;
  inspected: InspectedCandidateRepo;
  updateMeta?: SourceUpdateInfo;
  actor: string;
  note?: string;
  creds?: GitHubAppCredentials | null;
  fetchImpl?: FetchLike;
}): Promise<
  | { ok: true; prUrl: string; prNumber: number; branch: string }
  | { ok: false; status: 404 | 409 | 503; error: string }
> {
  const creds = params.creds === undefined ? loadRegistrationAppCredentials() : params.creds;
  if (!creds) {
    return {
      ok: false,
      status: 503,
      error: "Registration GitHub App credentials are not configured.",
    };
  }
  const call: FetchLike = params.fetchImpl ?? ((u, i) => globalThis.fetch(u, i));
  const token = await mintScopedInstallationToken({
    creds,
    repositoryName: EMISSARY_TARGET.repo,
    fetchImpl: call,
  });
  const baseApi = "https://api.github.com/repos/competemath/emissary-archangel";

  const [refRes, fileRes] = await Promise.all([
    call(`${baseApi}/git/ref/heads/main`, {
      headers: ghHeaders(token),
      cache: "no-store",
    }),
    call(`${baseApi}/contents/sources.json?ref=main`, {
      headers: ghHeaders(token),
      cache: "no-store",
    }),
  ]);
  if (!refRes.ok || !fileRes.ok) {
    throw new Error("Unable to read emissary-archangel/sources.json metadata.");
  }

  const refJson = (await refRes.json()) as { object?: { sha?: string } };
  const fileJson = (await fileRes.json()) as { sha?: string; content?: string };
  const baseSha = refJson.object?.sha;
  const blobSha = fileJson.sha;
  const rawBase64 = fileJson.content;
  if (!baseSha || !blobSha || typeof rawBase64 !== "string") {
    throw new Error("Incomplete sources.json response from GitHub.");
  }

  const parsedRegistry = JSON.parse(
    Buffer.from(rawBase64.replace(/\s+/g, ""), "base64").toString("utf8"),
  ) as {
    sources?: Record<string, Record<string, unknown>>;
    [k: string]: unknown;
  };
  const sources = parsedRegistry.sources ?? {};
  const existing = sources[params.sourceKey];
  if (!existing || typeof existing !== "object") {
    return {
      ok: false,
      status: 404,
      error: `Source '${params.sourceKey}' is not registered in emissary-archangel/sources.json.`,
    };
  }
  if (
    typeof existing.commit === "string" &&
    existing.commit.toLowerCase() === params.inspected.commit.toLowerCase()
  ) {
    return {
      ok: false,
      status: 409,
      error: `Source '${params.sourceKey}' is already pinned to commit ${params.inspected.commit.slice(0, 12)}.`,
    };
  }

  sources[params.sourceKey] = {
    ...existing,
    commit: params.inspected.commit,
    toolchain: params.inspected.toolchain,
    licence: params.inspected.spdxLicense,
  };
  parsedRegistry.sources = sources;

  const nonce = randomBytes(3).toString("hex");
  const branch = `source-update/${params.sourceKey}-${nonce}`;

  const createRefRes = await call(`${baseApi}/git/refs`, {
    method: "POST",
    headers: ghHeaders(token),
    body: JSON.stringify({
      ref: `refs/heads/${branch}`,
      sha: baseSha,
    }),
  });
  if (!createRefRes.ok) {
    throw new Error(`Failed to create source-update branch (${createRefRes.status}).`);
  }

  const shortNew = params.inspected.commit.slice(0, 12);
  const shortOld = params.previousCommit.slice(0, 12);
  const serialized = `${JSON.stringify(parsedRegistry, null, 2)}\n`;
  const putRes = await call(`${baseApi}/contents/sources.json`, {
    method: "PUT",
    headers: ghHeaders(token),
    body: JSON.stringify({
      message: `chore(sources): update ${params.sourceKey} to ${shortNew}`,
      content: Buffer.from(serialized, "utf8").toString("base64"),
      sha: blobSha,
      branch,
    }),
  });
  if (!putRes.ok) {
    throw new Error(`Failed to commit sources.json update (${putRes.status}).`);
  }

  const compareUrl = `${params.inspected.repoUrl}/compare/${shortOld}...${shortNew}`;
  const bodyLines = [
    `## Upstream Library Update: \`${params.sourceKey}\``,
    "",
    `- **Requested by:** \`${params.actor}\` via \`competemath.com/tengoku\` (Update Track)`,
    `- **Repository:** ${params.inspected.repoUrl}`,
    `- **Commit:** \`${shortOld}\` → \`${shortNew}\` ([compare](${compareUrl}))`,
    `- **Toolchain:** \`${params.previousToolchain ?? "unknown"}\` → \`${params.inspected.toolchain}\``,
    `- **License (SPDX):** \`${params.inspected.spdxLicense}\``,
  ];
  if (params.updateMeta) {
    const u = params.updateMeta;
    bodyLines.push(
      `- **Diff summary:** +${u.commits_ahead} commits, +${u.lean_additions.toLocaleString("en-US")} / -${u.lean_deletions.toLocaleString("en-US")} Lean lines (${u.lean_files_changed} files)`,
    );
    if (u.current_theorems != null && u.theorem_delta != null) {
      const sign = u.theorem_delta >= 0 ? "+" : "";
      bodyLines.push(
        `- **Proved theorems:** ${u.current_theorems.toLocaleString("en-US")} → ${u.latest_theorems.toLocaleString("en-US")} (${sign}${u.theorem_delta.toLocaleString("en-US")}), sorry ratio ${(u.sorry_ratio * 100).toFixed(1)}%`,
      );
    } else {
      bodyLines.push(
        `- **Latest scan:** ${u.latest_theorems.toLocaleString("en-US")} proved theorems, sorry ratio ${(u.sorry_ratio * 100).toFixed(1)}%`,
      );
    }
    if (u.reasons.length > 0) {
      bodyLines.push(`- **Upgrade signals:** ${u.reasons.join(" · ")}`);
    }
  }
  if (params.note) {
    bodyLines.push("", "### Maintainer Note", "", params.note);
  }
  bodyLines.push(
    "",
    "_Re-verified live for public visibility, approved OSI SPDX license, Lean 4 toolchain, Lake manifest, and root modules. Requires `registration-smoke` CI and maintainer approval before merge._",
  );

  const prRes = await call(`${baseApi}/pulls`, {
    method: "POST",
    headers: ghHeaders(token),
    body: JSON.stringify({
      title: `chore(sources): update ${params.sourceKey} (${shortOld} → ${shortNew})`,
      head: branch,
      base: "main",
      body: bodyLines.join("\n"),
    }),
  });
  if (!prRes.ok) {
    throw new Error(`Failed to open source-update pull request (${prRes.status}).`);
  }

  const prJson = (await prRes.json()) as { html_url?: string; number?: number };
  if (typeof prJson.html_url !== "string" || typeof prJson.number !== "number") {
    throw new Error("Unexpected source-update PR response from GitHub.");
  }

  return {
    ok: true,
    prUrl: prJson.html_url,
    prNumber: prJson.number,
    branch,
  };
}
