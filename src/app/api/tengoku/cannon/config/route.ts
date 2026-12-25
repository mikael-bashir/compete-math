import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/app/(auth)/auth";
import {
  isCannonMaintainer,
  stripPrivilegedCannonFields,
  validateCannonConfigSubmission,
  type IntakeConfig,
  type SessionLike,
} from "@/app/lib/cannon/schema";
import {
  fetchCannonDashboardState,
  openDeadDropConfigPr,
  type CannonDashboardState,
} from "@/app/lib/cannon/github";

export interface CannonConfigRouteDeps {
  getSession?: () => Promise<SessionLike>;
  env?: Record<string, string | undefined>;
  loadState?: () => Promise<CannonDashboardState>;
  openPr?: (args: {
    config: IntakeConfig;
    actor: string;
    summaryNote?: string;
  }) => Promise<{ prUrl: string; prNumber: number; branch: string }>;
}

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export async function handleGetCannonConfig(
  deps: CannonConfigRouteDeps = {},
): Promise<NextResponse> {
  const session = await (deps.getSession ? deps.getSession() : auth());
  if (!isCannonMaintainer(session, deps.env)) {
    return NextResponse.json(
      { error: "Forbidden" },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const state = await (deps.loadState ? deps.loadState() : fetchCannonDashboardState());
    return NextResponse.json(state, { headers: NO_STORE_HEADERS });
  } catch (err) {
    console.error("[cannon-config] GET failed:", (err as Error).message);
    return NextResponse.json(
      { error: "Unable to load cannon configuration state." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
}

export async function handlePostCannonConfig(
  request: NextRequest,
  deps: CannonConfigRouteDeps = {},
): Promise<NextResponse> {
  const session = await (deps.getSession ? deps.getSession() : auth());
  const maintainer = isCannonMaintainer(session, deps.env);
  if (!maintainer) {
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

  const envelope =
    body && typeof body === "object" && !Array.isArray(body) && "intake" in body
      ? (body as { intake: unknown; note?: unknown })
      : { intake: body, note: undefined };

  const summaryNote =
    typeof envelope.note === "string" && envelope.note.trim().length > 0
      ? envelope.note.trim().slice(0, 240)
      : undefined;

  let currentState: CannonDashboardState;
  try {
    currentState = await (deps.loadState ? deps.loadState() : fetchCannonDashboardState());
  } catch (err) {
    console.error("[cannon-config] state verification failed:", (err as Error).message);
    return NextResponse.json(
      { error: "Unable to verify against signed source registries." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const candidatePayload = maintainer
    ? envelope.intake
    : stripPrivilegedCannonFields(envelope.intake, currentState.intake);

  const regMap = new Map(currentState.registeredSources.map((s) => [s.key, s]));
  const verdict = validateCannonConfigSubmission({
    payload: candidatePayload,
    currentIntake: currentState.intake,
    registeredSources: regMap,
    isMaintainer: maintainer,
  });

  if (!verdict.ok) {
    return NextResponse.json(
      { error: verdict.error },
      { status: verdict.status, headers: NO_STORE_HEADERS },
    );
  }

  const actor =
    session?.user?.username?.trim() ||
    session?.user?.email?.trim() ||
    "maintainer";

  try {
    const pr = await (deps.openPr
      ? deps.openPr({ config: verdict.config, actor, summaryNote })
      : openDeadDropConfigPr({ config: verdict.config, actor, summaryNote }));
    return NextResponse.json(
      { ok: true, ...pr },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    console.error("[cannon-config] PR creation failed:", (err as Error).message);
    return NextResponse.json(
      { error: "Failed to open configuration PR on competemath/dead-drop." },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }
}

export async function GET() {
  return handleGetCannonConfig();
}

export async function POST(request: NextRequest) {
  return handlePostCannonConfig(request);
}
