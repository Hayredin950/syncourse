-- Hide the unreleased Ethiopian and Books shelves from regular readers.
--
-- Both trees are seeded by additive-2026-11-28-phase3.sql and are still being
-- filled, so staff should be able to author them without exposing empty or
-- half-finished branches on the public site. Topic categories that already
-- hold published courses/resources are deliberately untouched.
--
-- Idempotent: running it again leaves the same rows hidden.

UPDATE "Category"
SET "visible" = false
WHERE "slug" = 'ethiopian'
   OR "slug" LIKE 'ethiopian-%'
   OR "slug" = 'books'
   OR "slug" LIKE 'books-%';
