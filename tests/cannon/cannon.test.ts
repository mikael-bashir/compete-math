import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { NextRequest } from "next/server";
import {
  isCannonMaintainer,
  parseGitHubRepoUrl,
  parseRegistrationRequest,
  stripPrivilegedCannonFields,
  updatesCatalogReadSchema,
  validateCannonConfigSubmission,
  type IntakeConfig,
  type RegisteredSourceInfo,
  type SourceUpdateInfo,
} from "../../src/app/lib/cannon/schema";
import {
  checkRegistrationRateLimit,
  fetchCannonDashboardState,
  inspectCandidateLibraryRepo,
  mintGitHubAppJwt,
  openDeadDropConfigPr,
  openRegistrationRequestPr,
  openSourceUpdatePr,
  type CounterStore,
} from "../../src/app/lib/cannon/github";
import {
  handleGetCannonConfig,
  handlePostCannonConfig,
} from "../../src/app/api/tengoku/cannon/config/route";
import { handlePostRegisterRequest } from "../../src/app/api/tengoku/cannon/register-request/route";
import { handlePostProposeUpdate } from "../../src/app/api/tengoku/cannon/propose-update/route";

const FLT_COMMIT = "aa2d8b34692b16c70f699536de0d8e75b9a3e9ef";

const SAMPLE_REGISTERED: RegisteredSourceInfo = {
  key: "flt-anthropic",
  label: "flt-anthropic",
  repo: "https://github.com/anthropics/fermats-last-theorem",
  commit: FLT_COMMIT,
  toolchain: "leanprover/lean4:v4.33.0",
  roots: ["Theorems", "Definitions"],
  licence: "Apache-2.0",
  inTengokuMain: false,
};

const BASELINE_INTAKE: IntakeConfig = {
  version: 1,
  global: {
    paused: true,
    max_concurrent_sources: 1,
    max_daily_dispatches: 2,
    default_target: "sandbox",
  },
  sources: {
    "flt-anthropic": {
      kind: "library",
      enabled: false,
      target: "sandbox",
      commit: FLT_COMMIT,
      retry_nonce: 1,
      options: {
        frugal_fallback: "auto",
        per_module_export: "on",
        split_check: "auto",
        heavy_swap_gb: 48,
        parts_size: 300,
        only_modules: [],
      },
    },
    "tengoku-self": {
      kind: "self-bump",
      enabled: false,
      _comment: "Reserved",
    },
  },
};

class MemoryCounterStore implements CounterStore {
  public counts = new Map<string, number>();
  public ttls = new Map<string, number>();

  async incr(key: string): Promise<number> {
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    return next;
  }

  async decr(key: string): Promise<number> {
    const next = (this.counts.get(key) ?? 0) - 1;
    this.counts.set(key, next);
    return next;
  }

  async expire(key: string, seconds: number): Promise<number> {
    this.ttls.set(key, seconds);
    return 1;
  }
}

test("isCannonMaintainer: fails closed when unset and allows only explicit email/username matches", () => {
  const adminSession = {
    user: { id: "u1", email: "Mikael@Example.org", username: "mikael-bashir" },
  };
  assert.equal(isCannonMaintainer(adminSession, {}), false);
  assert.equal(
    isCannonMaintainer(null, { CANNON_ADMIN_EMAILS: "mikael@example.org" }),
    false,
  );
  assert.equal(
    isCannonMaintainer(adminSession, { CANNON_ADMIN_EMAILS: "other@example.org" }),
    false,
  );
  assert.equal(
    isCannonMaintainer(adminSession, { CANNON_ADMIN_EMAILS: "mikael@example.org" }),
    true,
  );
  assert.equal(
    isCannonMaintainer(adminSession, { CANNON_ADMIN_USERNAMES: "MIKAEL-BASHIR" }),
    true,
  );
});

test("stripPrivilegedCannonFields & validateCannonConfigSubmission: strips retry_nonce/self-bump and enforces hard caps", () => {
  const regMap = new Map([[SAMPLE_REGISTERED.key, SAMPLE_REGISTERED]]);

  const untrusted = {
    ...structuredClone(BASELINE_INTAKE),
    sources: {
      "flt-anthropic": {
        kind: "library",
        enabled: true,
        target: "sandbox",
        commit: FLT_COMMIT,
        retry_nonce: 99,
      },
      "tengoku-self": {
        kind: "self-bump",
        enabled: true,
      },
      "injected-self": {
        kind: "self-bump",
        enabled: true,
      },
    },
  };

  const stripped = stripPrivilegedCannonFields(untrusted, BASELINE_INTAKE) as IntakeConfig;
  const flt = stripped.sources["flt-anthropic"];
  assert.equal(flt.kind, "library");
  if (flt.kind === "library") {
    assert.equal(flt.retry_nonce, 1);
  }
  assert.equal(stripped.sources["tengoku-self"].enabled, false);
  assert.equal("injected-self" in stripped.sources, false);

  // Non-maintainer is always rejected with 403
  const nonMaint = validateCannonConfigSubmission({
    payload: stripped,
    currentIntake: BASELINE_INTAKE,
    registeredSources: regMap,
    isMaintainer: false,
  });
  assert.equal(nonMaint.ok, false);
  if (!nonMaint.ok) assert.equal(nonMaint.status, 403);

  // Out-of-range swap cap (> 64) rejected
  const overSwap = structuredClone(BASELINE_INTAKE);
  const fltOver = overSwap.sources["flt-anthropic"];
  if (fltOver.kind === "library" && fltOver.options) {
    fltOver.options.heavy_swap_gb = 128;
  }
  const overSwapRes = validateCannonConfigSubmission({
    payload: overSwap,
    currentIntake: BASELINE_INTAKE,
    registeredSources: regMap,
    isMaintainer: true,
  });
  assert.equal(overSwapRes.ok, false);

  // Unregistered library rejected
  const unreg = structuredClone(BASELINE_INTAKE);
  unreg.sources["evil-unregistered"] = {
    kind: "library",
    enabled: true,
    commit: FLT_COMMIT,
  };
  const unregRes = validateCannonConfigSubmission({
    payload: unreg,
    currentIntake: BASELINE_INTAKE,
    registeredSources: regMap,
    isMaintainer: true,
  });
  assert.equal(unregRes.ok, false);
  if (!unregRes.ok) assert.match(unregRes.error, /not in the signed registered source catalog/);

  // Commit drift rejected
  const drifted = structuredClone(BASELINE_INTAKE);
  const fltDrift = drifted.sources["flt-anthropic"];
  if (fltDrift.kind === "library") {
    fltDrift.commit = "1111111111111111111111111111111111111111";
  }
  const driftRes = validateCannonConfigSubmission({
    payload: drifted,
    currentIntake: BASELINE_INTAKE,
    registeredSources: regMap,
    isMaintainer: true,
  });
  assert.equal(driftRes.ok, false);

  // Valid maintainer submission passes
  const valid = structuredClone(BASELINE_INTAKE);
  valid.global.paused = false;
  const validRes = validateCannonConfigSubmission({
    payload: valid,
    currentIntake: BASELINE_INTAKE,
    registeredSources: regMap,
    isMaintainer: true,
  });
  assert.equal(validRes.ok, true);
});

test("config route handlers: non-maintainers get 403 on GET/POST; maintainers open dead-drop PR", async () => {
  const anonGet = await handleGetCannonConfig({
    getSession: async () => null,
    env: { CANNON_ADMIN_EMAILS: "admin@competemath.com" },
  });
  assert.equal(anonGet.status, 403);

  const nonAdminPost = await handlePostCannonConfig(
    new NextRequest("https://competemath.com/api/tengoku/cannon/config", {
      method: "POST",
      body: JSON.stringify({ intake: BASELINE_INTAKE }),
    }),
    {
      getSession: async () => ({ user: { id: "2", email: "visitor@example.com" } }),
      env: { CANNON_ADMIN_EMAILS: "admin@competemath.com" },
    },
  );
  assert.equal(nonAdminPost.status, 403);

  let openedBy = "";
  const adminPost = await handlePostCannonConfig(
    new NextRequest("https://competemath.com/api/tengoku/cannon/config", {
      method: "POST",
      body: JSON.stringify({ intake: BASELINE_INTAKE, note: "Enable sandbox probe" }),
    }),
    {
      getSession: async () => ({
        user: { id: "1", email: "admin@competemath.com", username: "mikael-bashir" },
      }),
      env: { CANNON_ADMIN_EMAILS: "admin@competemath.com" },
      loadState: async () => ({
        intake: BASELINE_INTAKE,
        registeredSources: [SAMPLE_REGISTERED],
        ledger: {},
        openPrs: [],
      }),
      openPr: async ({ actor }) => {
        openedBy = actor;
        return {
          prUrl: "https://github.com/competemath/dead-drop/pull/2",
          prNumber: 2,
          branch: "cannon-ui/test",
        };
      },
    },
  );
  assert.equal(adminPost.status, 201);
  assert.equal(openedBy, "mikael-bashir");
  const json = (await adminPost.json()) as { ok: boolean; prNumber: number };
  assert.equal(json.ok, true);
  assert.equal(json.prNumber, 2);
});

test("checkRegistrationRateLimit: enforces 2/day per user without draining global 10/day quota, and fails closed without store", async () => {
  const closed = await checkRegistrationRateLimit({ userKey: "u1", store: null });
  assert.equal(closed.allowed, false);
  if (!closed.allowed) assert.equal(closed.status, 503);

  const store = new MemoryCounterStore();
  const now = new Date("2026-12-25T01:00:00Z");

  const r1 = await checkRegistrationRateLimit({ userKey: "u1", store, now });
  const r2 = await checkRegistrationRateLimit({ userKey: "u1", store, now });
  const r3 = await checkRegistrationRateLimit({ userKey: "u1", store, now });
  assert.equal(r1.allowed, true);
  assert.equal(r2.allowed, true);
  assert.equal(r3.allowed, false);
  if (!r3.allowed) assert.equal(r3.status, 429);

  // Global counter must still be 2 (not 3), so spam from u1 never starves u2..u6!
  assert.equal(store.counts.get("cannon_reg_rl:global:2026-12-25"), 2);
});

test("parseGitHubRepoUrl & register-request route: validates GitHub URLs, rate limits after 2 requests, and opens registration PR", async () => {
  assert.deepEqual(parseGitHubRepoUrl("https://github.com/lsernau/grh-lean.git"), {
    owner: "lsernau",
    repo: "grh-lean",
    canonicalUrl: "https://github.com/lsernau/grh-lean",
  });
  for (const bad of [
    "http://github.com/lsernau/grh-lean",
    "https://gitlab.com/lsernau/grh-lean",
    "https://github.com/lsernau/grh-lean/tree/main",
    "https://github.com/lsernau/grh-lean?foo=1",
    "https://user:pass@github.com/lsernau/grh-lean",
  ]) {
    assert.equal(parseGitHubRepoUrl(bad), null, bad);
  }

  assert.equal(
    parseRegistrationRequest({
      repoUrl: "https://github.com/lsernau/grh-lean",
      subdir: "../escape",
      roots: ["Main"],
    }).ok,
    false,
  );

  const store = new MemoryCounterStore();
  const makeReq = () =>
    new NextRequest("https://competemath.com/api/tengoku/cannon/register-request", {
      method: "POST",
      body: JSON.stringify({
        repoUrl: "https://github.com/lsernau/grh-lean",
        subdir: "grh-compact",
        roots: ["Challenge", "Main"],
      }),
    });

  // Unauthenticated -> 401
  const unauth = await handlePostRegisterRequest(makeReq(), {
    getSession: async () => null,
    rateLimitStore: store,
  });
  assert.equal(unauth.status, 401);

  const deps = {
    getSession: async () => ({
      user: { id: "user-42", username: "leanfan", email: "fan@example.com" },
    }),
    rateLimitStore: store,
    inspectRepo: async () => ({
      ok: true as const,
      inspected: {
        repoUrl: "https://github.com/lsernau/grh-lean",
        commit: "72fead102f663d5c7a407964a13dc0cf9d977207",
        toolchain: "leanprover/lean4:v4.35.0",
        spdxLicense: "Apache-2.0",
        roots: ["Challenge", "Main"],
        subdir: "grh-compact",
      },
    }),
    openPr: async () => ({
      ok: true as const,
      prUrl: "https://github.com/competemath/emissary-archangel/pull/999",
      prNumber: 999,
      branch: "register-request/grh-lean-abc123",
    }),
  };

  const first = await handlePostRegisterRequest(makeReq(), deps);
  const second = await handlePostRegisterRequest(makeReq(), deps);
  const third = await handlePostRegisterRequest(makeReq(), deps);

  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(third.status, 429);
});

test("GitHub App client & repo inspector: scopes installation tokens to dead-drop / emissary-archangel and inspects Lean repos", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const creds = { appId: "12345", installationId: "67890", privateKeyPem: pem };

  const jwt = mintGitHubAppJwt(creds, 1_800_000_000);
  assert.equal(jwt.split(".").length, 3);

  const calls: { url: string; method: string; body?: string }[] = [];
  const fakeDeadDropFetch = async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    calls.push({ url, method, body });
    if (url.endsWith("/access_tokens")) {
      return new Response(JSON.stringify({ token: "ghs_scoped" }), { status: 201 });
    }
    if (url.endsWith("/git/ref/heads/main")) {
      return new Response(JSON.stringify({ object: { sha: FLT_COMMIT } }), { status: 200 });
    }
    if (url.includes("/contents/intake.json?ref=main")) {
      return new Response(JSON.stringify({ sha: "blobsha123" }), { status: 200 });
    }
    if (url.endsWith("/git/refs") && method === "POST") {
      return new Response(JSON.stringify({ ref: "refs/heads/cannon-ui/x" }), { status: 201 });
    }
    if (url.endsWith("/contents/intake.json") && method === "PUT") {
      return new Response(JSON.stringify({ commit: { sha: "newsha" } }), { status: 200 });
    }
    if (url.endsWith("/pulls") && method === "POST") {
      return new Response(
        JSON.stringify({ html_url: "https://github.com/competemath/dead-drop/pull/7", number: 7 }),
        { status: 201 },
      );
    }
    throw new Error(`Unexpected URL ${method} ${url}`);
  };

  const ddPr = await openDeadDropConfigPr({
    config: BASELINE_INTAKE,
    actor: "mikael-bashir",
    creds,
    fetchImpl: fakeDeadDropFetch,
  });
  assert.equal(ddPr.prNumber, 7);
  // Verify token mint explicitly scoped repositories to ["dead-drop"] ONLY
  const tokenBody = JSON.parse(calls[0].body ?? "{}") as { repositories?: string[] };
  assert.deepEqual(tokenBody.repositories, ["dead-drop"]);
  // Every repo call targeted competemath/dead-drop
  for (const c of calls.slice(1)) {
    assert.ok(c.url.startsWith("https://api.github.com/repos/competemath/dead-drop/"), c.url);
  }

  // Test inspectCandidateLibraryRepo + duplicate detection in openRegistrationRequestPr
  const parsedReq = parseRegistrationRequest({
    repoUrl: "https://github.com/lsernau/grh-lean",
    subdir: "grh-compact",
    roots: ["Main"],
  });
  assert.equal(parsedReq.ok, true);
  if (!parsedReq.ok) return;

  const inspectRes = await inspectCandidateLibraryRepo(parsedReq.data, {
    fetchImpl: async (url) => {
      if (url === "https://api.github.com/repos/lsernau/grh-lean") {
        return new Response(
          JSON.stringify({
            private: false,
            archived: false,
            default_branch: "main",
            license: { spdx_id: "Apache-2.0" },
          }),
          { status: 200 },
        );
      }
      if (url === "https://api.github.com/repos/lsernau/grh-lean/commits/main") {
        return new Response(
          JSON.stringify({ sha: "72fead102f663d5c7a407964a13dc0cf9d977207" }),
          { status: 200 },
        );
      }
      if (url.endsWith("/grh-compact/lean-toolchain")) {
        return new Response("leanprover/lean4:v4.35.0\n", { status: 200 });
      }
      if (url.endsWith("/grh-compact/lakefile.toml")) {
        return new Response('name = "grh"\n', { status: 200 });
      }
      if (url.endsWith("/grh-compact/lakefile.lean")) {
        return new Response("", { status: 404 });
      }
      if (url.includes("/contents/grh-compact?ref=")) {
        return new Response(JSON.stringify([{ name: "Main.lean" }]), { status: 200 });
      }
      throw new Error(`Unexpected inspect URL: ${url}`);
    },
  });
  assert.equal(inspectRes.ok, true);
  if (!inspectRes.ok) return;

  const regPr = await openRegistrationRequestPr({
    request: parsedReq.data,
    inspected: inspectRes.inspected,
    requester: "leanfan",
    creds,
    fetchImpl: async (url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/access_tokens")) {
        const b = JSON.parse(String(init?.body)) as { repositories?: string[] };
        assert.deepEqual(b.repositories, ["emissary-archangel"]);
        return new Response(JSON.stringify({ token: "ghs_reg" }), { status: 201 });
      }
      if (url.endsWith("/git/ref/heads/main")) {
        return new Response(JSON.stringify({ object: { sha: FLT_COMMIT } }), { status: 200 });
      }
      if (url.includes("/contents/sources.json?ref=main")) {
        const existing = Buffer.from(JSON.stringify({ sources: {} }), "utf8").toString("base64");
        return new Response(JSON.stringify({ sha: "srcsha", content: existing }), { status: 200 });
      }
      if (url.endsWith("/git/refs") && method === "POST") {
        return new Response(JSON.stringify({ ref: "ok" }), { status: 201 });
      }
      if (url.endsWith("/contents/sources.json") && method === "PUT") {
        return new Response(JSON.stringify({ commit: { sha: "c2" } }), { status: 200 });
      }
      if (url.endsWith("/pulls") && method === "POST") {
        return new Response(
          JSON.stringify({
            html_url: "https://github.com/competemath/emissary-archangel/pull/250",
            number: 250,
          }),
          { status: 201 },
        );
      }
      throw new Error(`Unexpected reg PR URL: ${method} ${url}`);
    },
  });
  assert.equal(regPr.ok, true);
});

const SAMPLE_UPDATE_COMMIT = "bb3e9c45703c27d810700647ef1e9f86c0b4fa00";

const SAMPLE_UPDATE: SourceUpdateInfo = {
  key: "flt-anthropic",
  label: "flt-anthropic",
  repo: "https://github.com/anthropics/fermats-last-theorem",
  registered_commit: FLT_COMMIT,
  latest_commit: SAMPLE_UPDATE_COMMIT,
  commits_ahead: 45,
  files_changed: 18,
  lean_files_changed: 14,
  lean_additions: 1420,
  lean_deletions: 110,
  registered_toolchain: "leanprover/lean4:v4.33.0",
  latest_toolchain: "leanprover/lean4:v4.34.0",
  toolchain_changed: true,
  current_theorems: 120,
  latest_theorems: 210,
  theorem_delta: 90,
  sorry_declarations: 0,
  sorry_ratio: 0,
  lean_files: 42,
  licence: "Apache-2.0",
  roots: ["Theorems", "Definitions"],
  subdir: null,
  stars: 820,
  pushed_at: "2026-12-25T10:00:00Z",
  scan_mode: "archive",
  sampled_files: null,
  in_tengoku_main: true,
  meets_criteria: true,
  reasons: ["45 commits ahead", "+1,420 Lean lines (14 files)", "+90 proved theorems (120 → 210)"],
  compare_url: `https://github.com/anthropics/fermats-last-theorem/compare/${FLT_COMMIT.slice(0, 12)}...${SAMPLE_UPDATE_COMMIT.slice(0, 12)}`,
  checked_at: "2026-12-26T10:00:00+00:00",
};

test("fetchCannonDashboardState: resolves processed libraries from data/intake + data/trusted, parses corpora, and attaches matching updates", async () => {
  const validCatalog = updatesCatalogReadSchema.parse({
    version: 1,
    generated_at: "2026-12-26T10:00:00+00:00",
    updates: {
      "flt-anthropic": SAMPLE_UPDATE,
      // Stale commit entry must NOT attach
      "processed-lib": {
        ...SAMPLE_UPDATE,
        key: "processed-lib",
        label: "processed-lib",
        repo: "https://github.com/org/processed-lib",
        registered_commit: "9999999999999999999999999999999999999999",
        compare_url: null,
      },
    },
  });
  assert.equal(Object.keys(validCatalog.updates).length, 2);

  const state = await fetchCannonDashboardState({
    fetchImpl: async (url) => {
      if (url.endsWith("/dead-drop/main/intake.json")) {
        return new Response(JSON.stringify(BASELINE_INTAKE), { status: 200 });
      }
      if (url.endsWith("/emissary-archangel/main/sources.json")) {
        return new Response(
          JSON.stringify({
            sources: {
              "flt-anthropic": {
                label: "flt-anthropic",
                repo: "https://github.com/anthropics/fermats-last-theorem",
                commit: FLT_COMMIT,
                toolchain: "leanprover/lean4:v4.33.0",
                roots: ["Theorems", "Definitions"],
                licence: "Apache-2.0",
              },
              "processed-lib": {
                label: "Processed Lib",
                repo: "https://github.com/org/processed-lib",
                commit: "1111111111111111111111111111111111111111",
                toolchain: "leanprover/lean4:v4.34.0",
                roots: ["ProcessedLib"],
                licence: "MIT",
              },
              "emissary-only-lib": {
                label: "Emissary Only",
                repo: "https://github.com/org/emissary-only-lib",
                commit: "2222222222222222222222222222222222222222",
                toolchain: "leanprover/lean4:v4.35.0",
                roots: ["EmissaryOnly"],
                licence: "Apache-2.0",
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/tengoku/main/schemas/sources.json")) {
        return new Response(
          JSON.stringify({
            corpora: {
              "flt-anthropic": { repo: "https://github.com/anthropics/fermats-last-theorem" },
              "processed-lib": { repo: "https://github.com/org/processed-lib" },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/tengoku/contents/data/intake")) {
        return new Response(JSON.stringify([{ name: "processed-lib", type: "dir" }]), {
          status: 200,
        });
      }
      if (url.includes("/tengoku/contents/data/trusted")) {
        return new Response(JSON.stringify([{ name: "mathlib-001.jsonl", type: "file" }]), {
          status: 200,
        });
      }
      if (url.endsWith("/dead-drop/main/updates.json")) {
        return new Response(JSON.stringify(validCatalog), { status: 200 });
      }
      if (url.includes("/dead-drop/contents/ledger")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/dead-drop/pulls")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      throw new Error(`Unexpected dashboard fetch URL: ${url}`);
    },
  });

  const byKey = new Map(state.registeredSources.map((s) => [s.key, s]));
  assert.equal(state.updatesGeneratedAt, "2026-12-26T10:00:00+00:00");

  // processed-lib is in data/intake AND corpora, stale update filtered out
  assert.equal(byKey.get("processed-lib")?.inTengokuMain, true);
  assert.equal(byKey.get("processed-lib")?.inTengokuRegistry, true);
  assert.equal(byKey.get("processed-lib")?.update, undefined);

  // flt-anthropic is in corpora, NOT in data/intake (unprocessed!), and has active update
  assert.equal(byKey.get("flt-anthropic")?.inTengokuMain, false);
  assert.equal(byKey.get("flt-anthropic")?.inTengokuRegistry, true);
  assert.equal(byKey.get("flt-anthropic")?.update?.latest_commit, SAMPLE_UPDATE_COMMIT);

  // emissary-only-lib is neither processed nor in tengoku/schemas/sources.json
  assert.equal(byKey.get("emissary-only-lib")?.inTengokuMain, false);
  assert.equal(byKey.get("emissary-only-lib")?.inTengokuRegistry, false);
});

test("propose-update route & openSourceUpdatePr: blocks non-maintainers (403), verifies target commit, and opens scoped emissary-archangel PR", async () => {
  const nonMaintRes = await handlePostProposeUpdate(
    new NextRequest("https://competemath.com/api/tengoku/cannon/propose-update", {
      method: "POST",
      body: JSON.stringify({ key: "flt-anthropic", targetCommit: SAMPLE_UPDATE_COMMIT }),
    }),
    {
      getSession: async () => ({ user: { id: "u2", email: "user@example.com" } }),
      env: { CANNON_ADMIN_EMAILS: "admin@competemath.com" },
    },
  );
  assert.equal(nonMaintRes.status, 403);

  let inspectedCommit: string | undefined;
  const maintRes = await handlePostProposeUpdate(
    new NextRequest("https://competemath.com/api/tengoku/cannon/propose-update", {
      method: "POST",
      body: JSON.stringify({
        key: "flt-anthropic",
        targetCommit: SAMPLE_UPDATE_COMMIT,
        note: "Upgrade to v4.34 with +90 theorems",
      }),
    }),
    {
      getSession: async () => ({
        user: { id: "u1", email: "admin@competemath.com", username: "mikael-bashir" },
      }),
      env: { CANNON_ADMIN_EMAILS: "admin@competemath.com" },
      loadState: async () => ({
        intake: BASELINE_INTAKE,
        registeredSources: [{ ...SAMPLE_REGISTERED, update: SAMPLE_UPDATE }],
        ledger: {},
        openPrs: [],
      }),
      inspectRepo: async (_req, opts) => {
        inspectedCommit = opts?.targetCommit;
        return {
          ok: true,
          inspected: {
            repoUrl: SAMPLE_REGISTERED.repo,
            commit: SAMPLE_UPDATE_COMMIT,
            toolchain: "leanprover/lean4:v4.34.0",
            spdxLicense: "Apache-2.0",
            roots: SAMPLE_REGISTERED.roots,
          },
        };
      },
      openUpdatePr: async ({ sourceKey, inspected, updateMeta }) => {
        assert.equal(sourceKey, "flt-anthropic");
        assert.equal(inspected.commit, SAMPLE_UPDATE_COMMIT);
        assert.equal(updateMeta?.commits_ahead, 45);
        return {
          ok: true,
          prUrl: "https://github.com/competemath/emissary-archangel/pull/310",
          prNumber: 310,
          branch: "source-update/flt-anthropic-abc123",
        };
      },
    },
  );
  assert.equal(maintRes.status, 201);
  assert.equal(inspectedCommit, SAMPLE_UPDATE_COMMIT);

  // Verify openSourceUpdatePr scopes installation token to emissary-archangel and updates sources.json commit
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const creds = { appId: "12345", installationId: "67890", privateKeyPem: pem };
  const captured: {
    sources?: Record<string, { commit?: string; toolchain?: string }>;
  } = {};

  const prRes = await openSourceUpdatePr({
    sourceKey: "flt-anthropic",
    previousCommit: FLT_COMMIT,
    previousToolchain: "leanprover/lean4:v4.33.0",
    inspected: {
      repoUrl: SAMPLE_REGISTERED.repo,
      commit: SAMPLE_UPDATE_COMMIT,
      toolchain: "leanprover/lean4:v4.34.0",
      spdxLicense: "Apache-2.0",
      roots: SAMPLE_REGISTERED.roots,
    },
    updateMeta: SAMPLE_UPDATE,
    actor: "mikael-bashir",
    creds,
    fetchImpl: async (url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/access_tokens")) {
        const b = JSON.parse(String(init?.body)) as { repositories?: string[] };
        assert.deepEqual(b.repositories, ["emissary-archangel"]);
        return new Response(JSON.stringify({ token: "ghs_upd" }), { status: 201 });
      }
      if (url.endsWith("/git/ref/heads/main")) {
        return new Response(JSON.stringify({ object: { sha: FLT_COMMIT } }), { status: 200 });
      }
      if (url.includes("/contents/sources.json?ref=main")) {
        const existing = Buffer.from(
          JSON.stringify({
            sources: {
              "flt-anthropic": {
                label: "flt-anthropic",
                repo: SAMPLE_REGISTERED.repo,
                commit: FLT_COMMIT,
                toolchain: "leanprover/lean4:v4.33.0",
                roots: SAMPLE_REGISTERED.roots,
                licence: "Apache-2.0",
              },
            },
          }),
          "utf8",
        ).toString("base64");
        return new Response(JSON.stringify({ sha: "srcsha", content: existing }), { status: 200 });
      }
      if (url.endsWith("/git/refs") && method === "POST") {
        return new Response(JSON.stringify({ ref: "ok" }), { status: 201 });
      }
      if (url.endsWith("/contents/sources.json") && method === "PUT") {
        const payload = JSON.parse(String(init?.body)) as { content: string };
        const decoded = JSON.parse(Buffer.from(payload.content, "base64").toString("utf8")) as {
          sources: Record<string, { commit?: string; toolchain?: string }>;
        };
        captured.sources = decoded.sources;
        return new Response(JSON.stringify({ commit: { sha: "c3" } }), { status: 200 });
      }
      if (url.endsWith("/pulls") && method === "POST") {
        return new Response(
          JSON.stringify({
            html_url: "https://github.com/competemath/emissary-archangel/pull/311",
            number: 311,
          }),
          { status: 201 },
        );
      }
      throw new Error(`Unexpected update PR URL: ${method} ${url}`);
    },
  });

  assert.equal(prRes.ok, true);
  assert.equal(captured.sources?.["flt-anthropic"]?.commit, SAMPLE_UPDATE_COMMIT);
  assert.equal(captured.sources?.["flt-anthropic"]?.toolchain, "leanprover/lean4:v4.34.0");
});
