/**
 * Is this FILED name the person the caller typed?
 *
 * Upstream name filters match any part of a name: "Cook" also returns Shane
 * Cooke, "Li" returns Liccardo. Here every word typed has to BE a word of the
 * name, or its short form ("Dan" / "Daniel"), and the surname has to be among them.
 */
import { nameWords } from "./site-names.js";

const SUFFIX = new Set(["jr", "sr", "ii", "iii", "iv", "md", "phd", "dr", "hon", "mr", "mrs", "ms"]);
const words = (name: string) => nameWords(name).filter((w) => !SUFFIX.has(w));

/** The caller's text appears in the name as whole words. */
export function hasWholeWords(filed: string, typed: string): boolean {
  const have = new Set(words(filed));
  const want = words(typed);
  return want.length > 0 && want.every((w) => have.has(w));
}

const shortForm = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a)));

/** `filed` is "First Last", "Last, First" or, with lastFirst, "LAST FIRST M" as on a Form 4. */
export function isPerson(filed: string, typed: string, lastFirst = false): boolean {
  const have = words(filed);
  const want = words(typed);
  if (have.length === 0 || want.length === 0) return false;
  const comma = filed.indexOf(",");
  const beforeComma = comma > 0 ? words(filed.slice(0, comma)) : [];
  // "Van Hollen, Chris" -> hollen; "Rick Scott, Jr." has only a suffix after its comma.
  const family = lastFirst ? have[0] : beforeComma.length > 0 && words(filed.slice(comma)).length > 0 ? beforeComma[beforeComma.length - 1] : have[have.length - 1];
  return want.includes(family) && want.every((w) => w === family || have.some((h) => h !== family && shortForm(h, w)) || have.includes(w));
}
