/** The minimum a category row needs to decide whether a reader may see it. */
export interface CategoryVisibilityRow {
  id: string;
  parentId: string | null;
  visible: boolean;
}

/**
 * Drop categories that are hidden themselves or sit under a hidden ancestor.
 *
 * Visibility is inherited: releasing a branch means flipping one flag on its
 * root, and hiding a root must not leave its children stranded at the top of
 * the tree. Staff skip the filter entirely — they are the ones authoring the
 * unreleased branches.
 */
export function filterVisibleCategories<T extends CategoryVisibilityRow>(
  rows: T[],
  isStaff: boolean,
): T[] {
  if (isStaff) return rows;

  const byId = new Map(rows.map((row) => [row.id, row]));
  const hidden = new Map<string, boolean>();

  const isHidden = (row: T): boolean => {
    const known = hidden.get(row.id);
    if (known !== undefined) return known;

    let current: T | undefined = row;
    const seen = new Set<string>();
    let result = false;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (!current.visible) {
        result = true;
        break;
      }
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }

    hidden.set(row.id, result);
    return result;
  };

  return rows.filter((row) => !isHidden(row));
}
