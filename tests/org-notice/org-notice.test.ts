import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { isOrgUrl } from "../../src/app/lib/constants/site";
import { ORG_PROBES, probeOrg, resolveOrgHidden, visibilityOf } from "../../src/app/lib/org-status-core";

test("isOrgUrl: links into the organisation, and nothing else", () => {
  for (const url of [
    "https://github.com/competemath",
    "https://github.com/competemath/",
    "https://github.com/CompeteMath/tengoku",
    "https://github.com/competemath/tengoku/blob/8cfa337/Tengoku/Algebra/Group/Semigroup.lean#L227",
    "https://www.github.com/competemath/leak-services",
    "https://raw.githubusercontent.com/competemath/leak-services/main/install-leak-iv.sh",
    "https://api.github.com/repos/competemath/LRR/contents/x",
    "https://api.github.com/orgs/competemath",
  ]) assert.equal(isOrgUrl(url), true, url);
  for (const url of [
    undefined,
    null,
    "",
    "not a url",
    "https://competemath.com/tengoku",
    "https://github.com/competemathematics/tengoku",
    "https://github.com/mikael-bashir/compete-math",
    "https://github.com/leanprover/lean4/blob/v4.34.0-rc2/src/Init/Core.lean#L1",
    "https://example.com/competemath/tengoku",
    "https://github.com.evil.example/competemath",
    "https://api.github.com/repos/competemathx/LRR",
    "https://prove2.me/theorems/0b1e",
  ]) assert.equal(isOrgUrl(url), false, String(url));
});

// A page that links into the organisation must say so while it is hidden: every component file that names an organisation link also
// renders one of the notices from org-notice.tsx (which show only while GitHub hides it). A link added without one fails here.
const ROOTS = ["src/app", "src/components"];
const ORG_LINK = /github\.com\/competemath\b|raw\.githubusercontent\.com\/competemath\b|\bORG_URL\b|\bLEAK_SERVICES_URL\b/i;
const NOTICE = /\bOrgHidden(Banner|Note|NoteFor|Caveat)\b/;

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "api" ? [] : tsxFiles(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

/** The code without its comments: a link that is commented out is not shown to anyone. */
function code(source: string): string {
  return source.replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

test("every component that links into the organisation carries a notice", () => {
  const root = process.cwd(); // the tests run from the repository root
  const linking = ROOTS.flatMap((r) => tsxFiles(join(root, r))).filter((f) => ORG_LINK.test(code(readFileSync(f, "utf8"))));
  assert.ok(linking.length >= 8, `found only ${linking.length} files linking into the organisation: is the scan still looking?`);
  const silent = linking.filter((f) => !f.endsWith("org-notice.tsx") && !NOTICE.test(code(readFileSync(f, "utf8"))));
  assert.deepEqual(silent.map((f) => relative(root, f)), []);
});

test("visibilityOf: any 404 is hidden; otherwise any 200 is public; otherwise unknown", () => {
  assert.equal(visibilityOf([404, 404]), "hidden");
  assert.equal(visibilityOf([200, 404]), "hidden");
  assert.equal(visibilityOf([429, 404]), "hidden");
  assert.equal(visibilityOf([200, 200]), "public");
  assert.equal(visibilityOf([429, 200]), "public"); // github.com may rate-limit a server; the raw file still answers
  assert.equal(visibilityOf([0, 200]), "public");
  assert.equal(visibilityOf([0, 0]), "unknown");
  assert.equal(visibilityOf([500, 503]), "unknown");
  assert.equal(visibilityOf([429, 0]), "unknown");
});

test("probeOrg asks GitHub's organisation page and the Tengoku README with HEAD and a time limit, and survives a failed request", async () => {
  const asked: { url: string; init?: RequestInit }[] = [];
  const answers: Record<string, number | Error> = { [ORG_PROBES[0]]: new Error("timeout"), [ORG_PROBES[1]]: 404 };
  const fetch = async (url: string, init?: RequestInit) => {
    asked.push({ url, init });
    const a = answers[url];
    if (a instanceof Error) throw a;
    return new Response(null, { status: a });
  };
  assert.equal(await probeOrg(fetch), "hidden");
  assert.deepEqual(asked.map((a) => a.url).sort(), [...ORG_PROBES].sort());
  for (const a of asked) {
    assert.equal(a.init?.method, "HEAD");
    assert.ok(a.init?.signal instanceof AbortSignal);
  }
  assert.ok(ORG_PROBES.every((u) => isOrgUrl(u)), "every probe is an address in the organisation");
  answers[ORG_PROBES[0]] = 200;
  answers[ORG_PROBES[1]] = 200;
  assert.equal(await probeOrg(fetch), "public");
  answers[ORG_PROBES[0]] = new Error("timeout"); // a request that fails is no answer, not a 404
  assert.equal(await probeOrg(fetch), "public");
  answers[ORG_PROBES[1]] = new Error("timeout");
  assert.equal(await probeOrg(fetch), "unknown");
  // the REST API's /orgs/competemath answered 200 while the organisation was hidden, so it must not be one of the probes
  assert.ok(ORG_PROBES.every((u) => new URL(u).hostname !== "api.github.com"));
  assert.ok(ORG_PROBES.includes("https://github.com/competemath"));
});

test("resolveOrgHidden: ORG_NOTICE overrides; otherwise the cached answer; no answer means no notices", async () => {
  let checked = 0;
  const counting = async () => (checked++, true);
  assert.equal(await resolveOrgHidden("on", counting), true);
  assert.equal(await resolveOrgHidden("off", counting), false);
  assert.equal(checked, 0, "the check must not run under an override");
  assert.equal(await resolveOrgHidden(undefined, async () => true), true);
  assert.equal(await resolveOrgHidden(undefined, async () => false), false);
  assert.equal(await resolveOrgHidden("", async () => true), true);
  assert.equal(await resolveOrgHidden(undefined, async () => { throw new Error("no clear answer"); }), false);
});

test("the root layout asks GitHub and hands the answer to every page, or no notice could ever show", () => {
  const layout = code(readFileSync(join(process.cwd(), "src/app/layout.tsx"), "utf8"));
  assert.match(layout, /isOrgHidden\(\)/);
  assert.match(layout, /<OrgStatusProvider hidden=\{orgHidden\}>[\s\S]*\{children\}[\s\S]*<\/OrgStatusProvider>/);
});
