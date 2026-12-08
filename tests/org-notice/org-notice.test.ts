import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { ORG_HIDDEN, isOrgUrl } from "../../src/app/lib/constants/site";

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

// While the organisation is hidden, a page that links into it must say so: every component file that names an organisation link
// also renders one of the notices from org-notice.tsx. A link added later without one fails here, not in front of a visitor.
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

test("every component that links into the organisation shows the notice while it is hidden", { skip: !ORG_HIDDEN }, () => {
  const root = process.cwd(); // the tests run from the repository root
  const linking = ROOTS.flatMap((r) => tsxFiles(join(root, r))).filter((f) => ORG_LINK.test(code(readFileSync(f, "utf8"))));
  assert.ok(linking.length >= 8, `found only ${linking.length} files linking into the organisation: is the scan still looking?`);
  const silent = linking.filter((f) => !f.endsWith("org-notice.tsx") && !NOTICE.test(code(readFileSync(f, "utf8"))));
  assert.deepEqual(silent.map((f) => relative(root, f)), []);
});
