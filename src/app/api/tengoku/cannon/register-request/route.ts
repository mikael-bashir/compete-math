import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/app/(auth)/auth";
import {
  isSignedInUser,
  parseRegistrationRequest,
  type NormalizedRegistrationRequest,
  type SessionLike,
} from "@/app/lib/cannon/schema";
import {
  checkRegistrationRateLimit,
  inspectCandidateLibraryRepo,
  openRegistrationRequestPr,
  type CounterStore,
  type InspectedCandidateRepo,
} from "@/app/lib/cannon/github";

export interface RegisterRequestRouteDeps {
  getSession?: () => Promise<SessionLike>;
  rateLimitStore?: CounterStore | null;
  inspectRepo?: (
    req: NormalizedRegistrationRequest,
  ) => Promise<{ ok: true; inspected: InspectedCandidateRepo } | { ok: false; error: string }>;
  openPr?: (args: {
    request: NormalizedRegistrationRequest;
    inspected: InspectedCandidateRepo;
    requester: string;
  }) => Promise<
    | { ok: true; prUrl: string; prNumber: number; branch: string }
    | { ok: false; status: 409 | 503; error: string }
  >;
}

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export async function handlePostRegisterRequest(
  request: NextRequest,
  deps: RegisterRequestRouteDeps = {},
): Promise<NextResponse> {
  const session = await (deps.getSession ? deps.getSession() : auth());
  if (!isSignedInUser(session)) {
    return NextResponse.json(
      { error: "Sign-in required to request a Lean library." },
      { status: 401, headers: NO_STORE_HEADERS },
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

  const parsed = parseRegistrationRequest(body);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const userKey =
    session?.user?.id?.trim() ||
    session?.user?.email?.trim() ||
    session?.user?.username?.trim() ||
    "";

  const rl = await checkRegistrationRateLimit({
    userKey,
    store: deps.rateLimitStore,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: rl.error },
      { status: rl.status, headers: NO_STORE_HEADERS },
    );
  }

  const inspection = await (deps.inspectRepo
    ? deps.inspectRepo(parsed.data)
    : inspectCandidateLibraryRepo(parsed.data));
  if (!inspection.ok) {
    return NextResponse.json(
      { error: inspection.error },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const requester =
    session?.user?.username?.trim() ||
    session?.user?.id?.trim() ||
    "signed-in-user";

  try {
    const pr = await (deps.openPr
      ? deps.openPr({
          request: parsed.data,
          inspected: inspection.inspected,
          requester,
        })
      : openRegistrationRequestPr({
          request: parsed.data,
          inspected: inspection.inspected,
          requester,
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
        remainingToday: rl.userRemaining,
      },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    console.error("[cannon-register] PR creation failed:", (err as Error).message);
    return NextResponse.json(
      { error: "Unable to open library registration PR right now." },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }
}

export async function POST(request: NextRequest) {
  return handlePostRegisterRequest(request);
}
