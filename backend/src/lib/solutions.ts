/**
 * Solutions written against a blind export, and the shape they arrive in.
 *
 * The sanitiser matters more than it looks. These solutions are rendered as
 * HTML into a page that already shows the candidate their own answer, so
 * anything that can carry script or pull a remote resource has to go — the
 * text is not written by the admin who owns the page, and treating it as
 * trusted markup because it came from a script rather than a form would be
 * the wrong way round.
 */

export interface SolvedEntry {
  id: string;
  /**
   * The option the solution argues for: checked against the stored key.
   *
   * Null when the question could not be solved at all, in which case `issue`
   * says why. That happens, and it is worth recording rather than silently
   * dropping: this bank contains questions whose options do not belong to
   * their stem — one asks for a time in years and offers four rupee amounts —
   * and nothing else on the platform would ever surface them.
   */
  answer: "A" | "B" | "C" | "D" | null;
  /** The explanation itself, as simple HTML. Empty when `answer` is null. */
  solution: string;
  /** Why this question could not be solved. Only read when `answer` is null. */
  issue?: string;
}

/** Tags a solution may use. Enough to show working, and nothing more. */
const ALLOWED = new Set(["p", "br", "b", "strong", "i", "em", "ul", "ol", "li", "sup", "sub", "code"]);

/**
 * Strips a solution down to the tags above, with no attributes at all.
 *
 * Attribute-free is deliberate rather than lazy: there is no attribute these
 * solutions need, and allowing even `class` means maintaining a judgement
 * about which values are safe. An empty allowance needs no such judgement.
 */
export function sanitizeSolution(html: string): string {
  if (!html) return "";
  const cleaned = html
    // Whole elements whose *content* is also unsafe, not just their tags.
    .replace(/<(script|style|iframe|object|embed|svg|math)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(script|style|iframe|object|embed|svg|math)\b[^>]*\/?>/gi, "")
    .replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g, (tag, name: string) => {
      const lower = name.toLowerCase();
      if (!ALLOWED.has(lower)) return "";
      // Rebuilt from the name alone, so no attribute survives.
      return tag.startsWith("</") ? `</${lower}>` : lower === "br" ? "<br>" : `<${lower}>`;
    });
  return cleaned.trim();
}
