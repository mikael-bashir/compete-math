import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/app/(auth)/auth";
import {
  isCannonMaintainer,
  parseGitHubRepoUrl,
  proposeSourceUpdateInputSchema,
  type NormalizedRegistrationRequest,
  type SessionLike,
  type SourceUpdateInfo,
} from "@/app/lib/cannon/schema";
import {
  fetchCannonDashboardState,
  inspectCandidateLibraryRepo,
  openSourceUpdatePr,
  type CannonDashboardState,
  type InspectedCandidateRepo,
} from "@/app/lib/cannon/github";

export interface ProposeUpdateRouteDeps {
  getSession?: () => Promise<SessionLike>;
  env?: Record<string, string | undefined>;
  loadState?: () => Promise<CannonDashboardState>;
  inspectRepo?: (
    req: NormalizedRegistrationRequest,
    opts?: { targetCommit?: string },
  ) => Promise<{ ok: true; inspected: InspectedCandidateRepo } | { ok: false; error: string }>;
  openUpdatePr?: (args: {
    sourceKey: string;
    previousCommit: string;
    previousToolchain?: string;
    inspected: InspectedCandidateRepo;
    updateMeta?: SourceUpdateInfo;
    actor: string;
    note?: string;
  }) => Promise<
    | { ok: true; prUrl: string; prNumber: number; branch: string }
    | { ok: false; status: 404 | 409 | 503; error: string }
  >;
}

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export async function handlePostProposeUpdate(
  request: NextRequest,
  deps: ProposeUpdateRouteDeps = {},
): Promise<NextResponse> {
  const session = await (deps.getSession ? deps.getSession() : auth());
  if (!isCannonMaintainer(session, deps.env)) {
    return NextResponse.json(
      { error: "Forbidden" },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const parsed = proposeSourceUpdateInputSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where = first?.path?.length ? `${first.path.join(".")}: ` : "";
    return NextResponse.json(
      { error: `${where}${first?.message ?? "Invalid update request payload."}` },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  let state: CannonDashboardState;
  try {
    state = await (deps.loadState ? deps.loadState() : fetchCannonDashboardState());
  } catch (err) {
    console.error("[cannon-update] state fetch failed:", (err as Error).message);
    return NextResponse.json(
      { error: "Unable to read registered source catalogs." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const reg = state.registeredSources.find((s) => s.key === parsed.data.key);
  if (!reg) {
    return NextResponse.json(
      { error: `Source '${parsed.data.key}' is not in the signed registered catalog.` },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }

  if (reg.commit.toLowerCase() === parsed.data.targetCommit.toLowerCase()) {
    return NextResponse.json(
      { error: `Source '${reg.key}' is already pinned to commit ${reg.commit.slice(0, 12)}.` },
      { status: 409, headers: NO_STORE_HEADERS },
    );
  }

  const gh = parseGitHubRepoUrl(reg.repo);
  if (!gh) {
    return NextResponse.json(
      { error: `Registered repo URL for '${reg.key}' is not a valid GitHub URL.` },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const inspectReq: NormalizedRegistrationRequest = {
    owner: gh.owner,
    repo: gh.repo,
    repoUrl: gh.canonicalUrl,
    key: reg.key,
    label: reg.label,
    subdir: reg.subdir,
    roots: reg.roots,
  };

  const inspection = await (deps.inspectRepo
    ? deps.inspectRepo(inspectReq, { targetCommit: parsed.data.targetCommit })
    : inspectCandidateLibraryRepo(inspectReq, { targetCommit: parsed.data.targetCommit }));
  if (!inspection.ok) {
    return NextResponse.json(
      { error: `Target commit failed Tengoku criteria check: ${inspection.error}` },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const actor =
    session?.user?.username?.trim() ||
    session?.user?.email?.trim() ||
    "maintainer";

  const matchingUpdate =
    reg.update && reg.update.latest_commit.toLowerCase() === parsed.data.targetCommit.toLowerCase()
      ? reg.update
      : undefined;

  try {
    const pr = await (deps.openUpdatePr
      ? deps.openUpdatePr({
          sourceKey: reg.key,
          previousCommit: reg.commit,
          previousToolchain: reg.toolchain,
          inspected: inspection.inspected,
          updateMeta: matchingUpdate,
          actor,
          note: parsed.data.note,
        })
      : openSourceUpdatePr({
          sourceKey: reg.key,
          previousCommit: reg.commit,
          previousToolchain: reg.toolchain,
          inspected: inspection.inspected,
          updateMeta: matchingUpdate,
          actor,
          note: parsed.data.note,
        }));

    if (!pr.ok) {
      return NextResponse.json(
        { error: pr.error },
        { status: pr.status, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(
      {
        ok: true,
        prUrl: pr.prUrl,
        prNumber: pr.prNumber,
        branch: pr.branch,
        inspected: inspection.inspected,
      },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    console.error("[cannon-update] PR creation failed:", (err as Error).message);
    return NextResponse.json(
      { error: "Failed to open source-update PR on competemath/emissary-archangel." },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }
}

export async function POST(request: NextRequest) {
  return handlePostProposeUpdate(request);
}
