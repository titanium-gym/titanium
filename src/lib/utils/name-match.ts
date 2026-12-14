/** Lowercase, strip accents and punctuation, collapse spaces. */
export function normalizeName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(name: string): string[] {
  return normalizeName(name).split(" ").filter(Boolean);
}

/** Every token of `short` is a prefix of a distinct token of `long` ("juan g" ⊂ "juan garcia lopez"). */
function tokensCovered(short: string[], long: string[]): boolean {
  const available = [...long];
  return short.every((t) => {
    const i = available.findIndex((l) => l.startsWith(t));
    if (i === -1) return false;
    available.splice(i, 1);
    return true;
  });
}

export type MatchKind = "exact" | "partial";

export interface NameMatch<T> {
  member: T;
  kind: MatchKind;
}

/**
 * Existing members a handwritten name may refer to: exact matches (ignoring
 * case, accents and punctuation) first, then partial ones where one name's
 * words abbreviate the other's. Never fuzzy beyond that: a wrong renewal is
 * worse than a duplicate the reviewer can spot.
 */
export function findNameMatches<T extends { full_name: string }>(
  name: string,
  members: readonly T[]
): NameMatch<T>[] {
  const target = tokens(name);
  if (target.length === 0) return [];
  const targetKey = target.join(" ");

  const exact: NameMatch<T>[] = [];
  const partial: NameMatch<T>[] = [];
  for (const member of members) {
    const candidate = tokens(member.full_name);
    if (candidate.length === 0) continue;
    if (candidate.join(" ") === targetKey) {
      exact.push({ member, kind: "exact" });
    } else if (
      // A single shared first name ("juan") is too weak to suggest anyone.
      Math.min(target.length, candidate.length) >= 2 &&
      (tokensCovered(target, candidate) || tokensCovered(candidate, target))
    ) {
      partial.push({ member, kind: "partial" });
    }
  }
  return [...exact, ...partial];
}
