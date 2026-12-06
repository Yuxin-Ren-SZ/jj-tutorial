// Which challenges belong to which lesson (used for sidebar progress marks).
export const LESSON_CHALLENGES: Record<string, string[]> = {
  '02-getting-started': ['first-commits'],
  '03-change-ids': ['describe-by-id'],
  '04-editing-history': ['fix-typo', 'split-mixed', 'mutable-boundary'],
  '05-branches-and-rebase': ['reorder-stack', 'merge-features'],
  '06-bookmarks-and-remotes': ['publish-feature', 'catch-up'],
  '07-conflicts': ['resolve-conflict'],
  '08-undo': ['undo-mistakes'],
  '09-revsets': ['revset-queries'],
  '10-workflows': ['absorb-review'],
};
