import { test } from "node:test";
import assert from "node:assert/strict";
import { apiUrlForRaw, readGitHub } from "../../src/app/lib/github-read";

const RAW = "https://raw.githubusercontent.com/competemath/tengoku/8cfa337c09cfc7ade3b3f024cfa82a436f700349/Tengoku/Algebra/Group/Semigroup.lean";
const API = "https://api.github.com/repos/competemath/tengoku/contents/Tengoku/Algebra/Group/Semigroup.lean?ref=8cfa337c09cfc7ade3b3f024cfa82a436f700349";

type Call = { url: string; init?: RequestInit };

/** A fetch that answers each call with the next of `answers` (a status, or an Error to throw) and records what it was asked. */
function fakeFetch(...answers: (number | Error)[]) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const a = answers.shift();
    if (a === undefined) throw new Error(`unexpected call ${calls.length}: ${url}`);
    if (a instanceof Error) throw a;
    return new Response(a === 304 ? null : a === 200 ? `body of call ${calls.length}` : "no", { status: a });
  };
  return { fetch, calls };
}

const auth = (c: Call) => new Headers(c.init?.headers).get("authorization");

test("apiUrlForRaw: the contents endpoint for a raw link, null for anything else", () => {
  assert.equal(apiUrlForRaw(RAW), API);
  assert.equal(
    apiUrlForRaw("https://raw.githubusercontent.com/competemath/tengoku/main/data/stats.json"),
    "https://api.github.com/repos/competemath/tengoku/contents/data/stats.json?ref=main",
  );
  assert.equal(
    apiUrlForRaw("https://raw.githubusercontent.com/o/r/main/a%20b/c#d.lean"),
    "https://api.github.com/repos/o/r/contents/a%20b/c?ref=main",
  );
  for (const url of [
    "https://raw.githubusercontent.com/competemath/tengoku/main",
    "https://raw.githubusercontent.com/competemath/tengoku/main/",
    "https://raw.githubusercontent.com/competemath",
    "https://github.com/competemath/tengoku/blob/main/README.md",
    "https://raw.githubusercontent.com.evil.example/competemath/tengoku/main/x",
    "not a url",
  ]) assert.equal(apiUrlForRaw(url), null, url);
});

test("a read GitHub serves anonymously is made once, without the token", async () => {
  const f = fakeFetch(200);
  const res = await readGitHub(RAW, { next: { revalidate: 60 } } as RequestInit, { token: "t", fetch: f.fetch });
  assert.equal(res.status, 200);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, RAW);
  assert.equal(auth(f.calls[0]), null);
});

for (const refused of [404, 401, 403, 429]) {
  test(`a raw read refused with ${refused} is read again through the contents API with the token`, async () => {
    const f = fakeFetch(refused, 200);
    const res = await readGitHub(RAW, { method: "HEAD", next: { revalidate: 3600 } } as RequestInit, { token: "t", fetch: f.fetch });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "body of call 2");
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].url, API);
    assert.equal(auth(f.calls[1]), "Bearer t");
    assert.equal(new Headers(f.calls[1].init?.headers).get("accept"), "application/vnd.github.raw");
    // the rest of the request is kept: the method, and Next's cache options
    assert.equal(f.calls[1].init?.method, "HEAD");
    assert.deepEqual((f.calls[1].init as { next?: unknown }).next, { revalidate: 3600 });
  });
}

test("an API call refused anonymously is made again at the same address with the token, its own Accept kept", async () => {
  const url = "https://api.github.com/repos/competemath/tengoku/commits/main";
  const f = fakeFetch(404, 200);
  const res = await readGitHub(url, { headers: { Accept: "application/vnd.github+json" } }, { token: "t", fetch: f.fetch });
  assert.equal(res.status, 200);
  assert.equal(f.calls[1].url, url);
  assert.equal(auth(f.calls[1]), "Bearer t");
  assert.equal(new Headers(f.calls[1].init?.headers).get("accept"), "application/vnd.github+json");
});

test("without a token the anonymous answer stands", async () => {
  const f = fakeFetch(404);
  const res = await readGitHub(RAW, {}, { token: "", fetch: f.fetch });
  assert.equal(res.status, 404);
  assert.equal(f.calls.length, 1);
});

test("a server error or a redirect is not a refusal: no second read", async () => {
  for (const status of [500, 502, 304]) {
    const f = fakeFetch(status);
    const res = await readGitHub(RAW, {}, { token: "t", fetch: f.fetch });
    assert.equal(res.status, status);
    assert.equal(f.calls.length, 1);
  }
});

test("the token goes to api.github.com only: never to another host, nor to github.com itself", async () => {
  for (const url of ["https://example.com/competemath/tengoku/main/x", "https://github.com/competemath/tengoku/blob/main/x", "https://raw.githubusercontent.com/o/r/main"]) {
    const f = fakeFetch(404);
    const res = await readGitHub(url, {}, { token: "t", fetch: f.fetch });
    assert.equal(res.status, 404, url);
    assert.equal(f.calls.length, 1, url);
    assert.equal(auth(f.calls[0]), null, url);
  }
});

test("when the token's read fails or throws, the caller sees the anonymous answer", async () => {
  for (const second of [404, 401, 500, new Error("network")]) {
    const f = fakeFetch(404, second);
    const res = await readGitHub(RAW, {}, { token: "t", fetch: f.fetch });
    assert.equal(res.status, 404, String(second));
    assert.equal(await res.text(), "no");
  }
});

test("an anonymous read that throws is not retried: the error reaches the caller as before", async () => {
  const f = fakeFetch(new Error("offline"));
  await assert.rejects(readGitHub(RAW, {}, { token: "t", fetch: f.fetch }), /offline/);
  assert.equal(f.calls.length, 1);
});

test("the token is read from TENGOKU_COUNT_TOKEN, then GITHUB_TOKEN", async () => {
  const saved = { a: process.env.TENGOKU_COUNT_TOKEN, b: process.env.GITHUB_TOKEN };
  try {
    delete process.env.TENGOKU_COUNT_TOKEN;
    process.env.GITHUB_TOKEN = "gh";
    let f = fakeFetch(404, 200);
    await readGitHub(RAW, {}, { fetch: f.fetch });
    assert.equal(auth(f.calls[1]), "Bearer gh");
    process.env.TENGOKU_COUNT_TOKEN = "count";
    f = fakeFetch(404, 200);
    await readGitHub(RAW, {}, { fetch: f.fetch });
    assert.equal(auth(f.calls[1]), "Bearer count");
  } finally {
    if (saved.a === undefined) delete process.env.TENGOKU_COUNT_TOKEN;
    else process.env.TENGOKU_COUNT_TOKEN = saved.a;
    if (saved.b === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = saved.b;
  }
});

test("a refused answer handed back as one branch of a tee (as Next's fetch does) does not hang the read", async () => {
  const kept: ReadableStream[] = [];
  const teed = (status: number, body: string) => {
    const [mine, theirs] = new Response(body).body!.tee();
    kept.push(theirs); // Next keeps the other branch for its cache and never reads it here
    return new Response(mine, { status });
  };
  const answers = [teed(404, "anonymous"), teed(200, "with the token")];
  const fetch = async () => answers.shift()!;
  const timeout = new Promise<string>((resolve) => setTimeout(() => resolve("hung"), 2000).unref());
  const res = await Promise.race([readGitHub(RAW, {}, { token: "t", fetch }), timeout]);
  assert.notEqual(res, "hung");
  assert.equal(await (res as Response).text(), "with the token");

  const refused = [teed(404, "anonymous"), teed(404, "with the token")];
  const fetch2 = async () => refused.shift()!;
  const res2 = await Promise.race([readGitHub(RAW, {}, { token: "t", fetch: fetch2 }), timeout]);
  assert.notEqual(res2, "hung");
  assert.equal(await (res2 as Response).text(), "anonymous");
});

test("when the token's read fails too, the server log says why, and never shows the token", async () => {
  const logged: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => void logged.push(a.join(" "));
  try {
    const limited = async (url: string) =>
      url.startsWith("https://api.github.com/")
        ? new Response("no", { status: 403, headers: { "x-ratelimit-remaining": "0" } })
        : new Response("no", { status: 404 });
    await readGitHub(RAW, {}, { token: "secret-token-value", fetch: limited });
    const throws = async (url: string) => {
      if (url.startsWith("https://api.github.com/")) throw new Error("connect ETIMEDOUT");
      return new Response("no", { status: 404 });
    };
    await readGitHub(RAW, {}, { token: "secret-token-value", fetch: throws });
    await readGitHub(RAW, {}, { token: "secret-token-value", fetch: async () => new Response("ok") }); // served anonymously: nothing to say
  } finally {
    console.warn = warn;
  }
  assert.equal(logged.length, 2);
  assert.match(logged[0], /contents\/Tengoku\/Algebra\/Group\/Semigroup\.lean 403, 0 requests left this hour/);
  assert.match(logged[1], /failed: connect ETIMEDOUT/);
  for (const line of logged) {
    assert.doesNotMatch(line, /secret-token-value/);
    assert.doesNotMatch(line, /\?ref=/);
  }
});
