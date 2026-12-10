-- Drop the credential store 0001 created. Staff sign in at the OIDC issuer and their session
-- is a signed cookie (src/staff-auth.ts), so nothing has read or written these tables since
-- that change. The staff roster (`staff_actor`, 0002) stays: it is the one table this
-- database is for.
--
-- This deletes rows, and a migration has no way back. The tables that reference `user`
-- go first.

DROP TABLE IF EXISTS session;
DROP TABLE IF EXISTS account;
DROP TABLE IF EXISTS verification;
DROP TABLE IF EXISTS user;
