// Reading a file from GitHub on the server: as any visitor would first, then with the server's token only if GitHub refuses.
//
// The anonymous read is the normal route, so nothing depends on a token being configured, and a token that has expired or lost
// access breaks nothing. The token is the fallback for a repository GitHub will not show the public: competemath was flagged and
// hidden on 2026-12-08, and from then on every anonymous read of it was a 404. A hidden repository refuses raw.githubusercontent.com
// even with a token, so a raw file is read again through the REST API's contents endpoint (the same bytes, with the raw media type),
// which does accept the token. The token is only ever sent to api.github.com.
//
// Next caches a fetch only on a 200 and keys it by its headers too, so the anonymous 404 is never cached and the token's answer is
// cached apart from it: once the repository is public again, the anonymous read simply succeeds.

/** What GitHub answers a visitor it will not serve: 404 for a hidden or private repository, 401 and 403 for a refusal, 429 when rate limited. */
const REFUSED = new Set([401, 403, 404, 429]);

export function githubToken(): string {
  return process.env.TENGOKU_COUNT_TOKEN || process.env.GITHUB_TOKEN || "";
}

/** The REST API address that serves the same file as a raw.githubusercontent.com link (`owner/repo/ref/path`), or null for any other link.
 * The ref is taken to be one segment (a commit or a branch without a slash), as every raw link this app builds is. */
export function apiUrlForRaw(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.hostname !== "raw.githubusercontent.com") return null;
  const [owner, repo, ref, ...path] = u.pathname.split("/").slice(1).map(decodeURIComponent);
  if (!owner || !repo || !ref || path.length === 0 || path.some((p) => p === "")) return null;
  const segments = path.map(encodeURIComponent).join("/");
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${segments}?ref=${encodeURIComponent(ref)}`;
}

/** Where the token's read goes: the contents endpoint for a raw file, the same address for an API call, nowhere for anything else. */
function withToken(url: string): string | null {
  const api = apiUrlForRaw(url);
  if (api) return api;
  try {
    return new URL(url).hostname === "api.github.com" ? url : null;
  } catch {
    return null;
  }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Let go of a response that will not be read, without waiting. Next hands back one branch of a tee'd body (cloneResponse, for its
 * fetch cache and deduplication), and cancelling one branch of a tee settles only once the other is cancelled too, which may be
 * never: awaiting it hung every production build that read through the token (2026-12-08, /api/tengoku/stats and /libraries). */
function discard(res: Response): void {
  res.body?.cancel().catch(() => {});
}

/** Say in the server log that the token's read did not work either, and why (never the token): the caller only sees the anonymous
 * answer, so without this a token that lacks access or has run out of requests looks exactly like a file that does not exist. */
function refused(target: string, why: string): void {
  console.warn(`[github-read] the token's read of ${target.split("?")[0]} ${why}`);
}

/** `fetch(url, init)` for a file or API call on GitHub. When GitHub refuses the anonymous read and a token is configured, the read is
 * made again with the token (see the top of this file), and that answer is returned if it succeeds. Otherwise, including when the
 * second read fails or throws, the anonymous answer is returned, so a caller sees exactly what it saw before. */
export async function readGitHub(url: string, init: RequestInit = {}, opts: { token?: string; fetch?: Fetch } = {}): Promise<Response> {
  const call: Fetch = opts.fetch ?? ((input, i) => globalThis.fetch(input, i));
  const first = await call(url, init);
  if (first.ok || !REFUSED.has(first.status)) return first;
  const token = opts.token ?? githubToken();
  const target = token ? withToken(url) : null;
  if (!target) return first;
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("X-GitHub-Api-Version", "2022-11-28");
  if (target !== url) headers.set("Accept", "application/vnd.github.raw");
  let second: Response;
  try {
    second = await call(target, { ...init, headers });
  } catch (e) {
    refused(target, `failed: ${(e as Error).message}`);
    return first;
  }
  if (!second.ok) {
    const left = second.headers.get("x-ratelimit-remaining");
    refused(target, `${second.status}${left === null ? "" : `, ${left} requests left this hour`}`);
    discard(second);
    return first;
  }
  discard(first);
  return second;
}
