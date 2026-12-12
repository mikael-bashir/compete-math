// Central place for site-wide constants so admin identity, nav routes and
// topic taxonomies stay consistent across pages and API routes.

export const ADMIN_EMAILS = ["bashir.mikael@outlook.com"];

export function isAdminEmail(email?: string | null): boolean {
  return !!email && ADMIN_EMAILS.includes(email.toLowerCase());
}

// Tier-2 navbar: two dropdown triggers (Learn, Research) plus a Donate
// button. Neither trigger is itself a page any more — Home used to be a real
// link, but on a wide touchscreen (desktop layout, no real hover) a trigger
// that ALSO navigates on tap is exactly the soft-lock risk this shape avoids:
// Home is now just the first item inside Learn's own dropdown, reached the
// same way as everything else in it. Research has no page of its own either —
// it is purely a menu onto the research-facing pages.
export const HOME_HREF = "/home";

export const LEARN_DROPDOWN = [
  { label: "Home", href: HOME_HREF },
  { label: "Community", href: "/community" },
  { label: "Practice", href: "/practice" },
  { label: "Leaderboard", href: "/global" },
] as const;

export const RESEARCH_DROPDOWN = [
  { label: "Leak", href: "/leak" },
  { label: "Tengoku", href: "/tengoku" },
  { label: "LRR", href: "/lrr" },
  { label: "Blog", href: "/blog" },
] as const;

// Theme/topic taxonomy for practice + community problems. Kept broad and close
// to exhaustive across competition and undergraduate mathematics so an admin can
// tag a problem precisely. Ordered by cluster (algebra → number theory → geometry
// → combinatorics → probability → analysis → discrete/CS → advanced) rather than
// alphabetically, so the picker reads sensibly. Existing rows keep whatever value
// they already have; "General" is the implicit fallback for untagged problems.
export const PROBLEM_TOPICS = [
  // Algebra
  "Algebra",
  "Elementary Algebra",
  "Polynomials",
  "Functional Equations",
  "Inequalities",
  "Sequences & Series",
  "Recurrence Relations",
  "Complex Numbers",
  "Roots of Unity",
  "Linear Algebra",
  "Matrices & Determinants",
  "Abstract Algebra",
  "Group Theory",
  "Ring & Field Theory",
  "Galois Theory",
  // Number Theory
  "Number Theory",
  "Divisibility",
  "Modular Arithmetic",
  "Prime Numbers",
  "Diophantine Equations",
  "Quadratic Residues",
  "Multiplicative Functions",
  "p-adic Valuations",
  "Continued Fractions",
  "Algebraic Number Theory",
  "Analytic Number Theory",
  // Geometry
  "Geometry",
  "Euclidean Geometry",
  "Triangle Geometry",
  "Circle Geometry",
  "Coordinate Geometry",
  "Trigonometry",
  "Vectors",
  "Transformational Geometry",
  "Projective Geometry",
  "Solid Geometry",
  "Combinatorial Geometry",
  "Differential Geometry",
  // Combinatorics
  "Combinatorics",
  "Enumerative Combinatorics",
  "Graph Theory",
  "Extremal Combinatorics",
  "Pigeonhole Principle",
  "Bijective Combinatorics",
  "Generating Functions",
  "Combinatorial Game Theory",
  "Ramsey Theory",
  "Order & Lattice Theory",
  // Probability & Statistics
  "Probability",
  "Combinatorial Probability",
  "Expected Value",
  "Random Processes",
  "Markov Chains",
  "Statistics",
  // Analysis & Calculus
  "Analysis",
  "Real Analysis",
  "Calculus",
  "Limits & Continuity",
  "Differential Calculus",
  "Integral Calculus",
  "Multivariable Calculus",
  "Differential Equations",
  "Complex Analysis",
  "Functional Analysis",
  "Measure Theory",
  "Fourier Analysis",
  // Discrete / Logic / CS
  "Logic",
  "Set Theory",
  "Discrete Mathematics",
  "Boolean Algebra",
  "Combinatorial Optimization",
  "Algorithms",
  "Computational Complexity",
  "Cryptography",
  "Information Theory",
  "Game Theory",
  // Topology & advanced
  "Topology",
  "Dynamical Systems",
  "Category Theory",
  "Mathematical Olympiad",
] as const;

export const DIFFICULTY_LEVELS = ["Easy", "Medium", "Hard", "Insane"] as const;

// Knowledge is expressed as a 1–5 "level" scale describing the prerequisite
// mathematical maturity, not the difficulty of the puzzle itself.
export const LEVELS = [
  {
    value: "Level 1",
    short: "Foundational",
    blurb:
      "A first-year primary school student would technically have the base knowledge to attempt it.",
  },
  {
    value: "Level 2",
    short: "Early secondary",
    blurb: "Knowledge content up to early high / secondary school.",
  },
  {
    value: "Level 3",
    short: "Sixth form / college",
    blurb: "Knowledge up to the end of sixth form / college.",
  },
  {
    value: "Level 4",
    short: "One advanced concept",
    blurb: "A challenge built around a single advanced, university-level concept.",
  },
  {
    value: "Level 5",
    short: "Multiple advanced concepts",
    blurb: "Several advanced concepts combined together in one problem.",
  },
] as const;

// Plain list of level values for <select> options and filters.
export const KNOWLEDGE_LEVELS = LEVELS.map((l) => l.value);

// Community problems cap each solver at this many answer attempts. Practice
// problems are uncapped.
export const COMMUNITY_MAX_ATTEMPTS = 3;

// Practice: a user must submit at least this many attempts before they may give
// up and reveal the answer + proof certificate. Enforced server-side.
export const PRACTICE_REVEAL_ATTEMPTS = 3;

export const DONATE_URL = "https://buy.stripe.com/eVq6oGethg9na8B7WD0Jq00";
export const GITHUB_URL = "https://github.com/mikael-bashir/compete-math";
/** The public organisation: every open-source project we are working on. */
export const ORG_URL = "https://github.com/competemath";
/** The Leak services moved from mikael-bashir/leak-services into the organisation (GitHub redirects the old address). */
export const LEAK_SERVICES_URL = `${ORG_URL}/leak-services`;

/** GitHub flagged the organisation on 2026-12-08, which hides it and every repository in it from the public: a visitor's link
 * to it opens GitHub's 404 page. While this is true the research pages carry
 * `OrgHiddenBanner` and every link into the organisation carries `OrgHiddenNote` (src/app/lib/components/org-notice.tsx).
 * Set it to false once GitHub restores the organisation and they all disappear together. */
export const ORG_HIDDEN = false;

/** Whether a link points into the organisation on GitHub: the organisation page, any of its repositories, or a raw file of one. */
export function isOrgUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    const owner = u.pathname.split("/")[1]?.toLowerCase();
    if (u.hostname === "github.com" || u.hostname === "www.github.com" || u.hostname === "raw.githubusercontent.com") return owner === "competemath";
    if (u.hostname === "api.github.com") return /^\/(repos|orgs)\/competemath(\/|$)/i.test(u.pathname);
    return false;
  } catch {
    return false;
  }
}
export const CONTACT_EMAIL = "bashir.mikael@outlook.com";
