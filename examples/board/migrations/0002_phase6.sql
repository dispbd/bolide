-- The sign-in and invite limits moved to @bolide/cache (its `bolide_cache` table), and the digest keys each mail
-- job instead of recording who got one.
drop table "limits";
drop table "digests";
