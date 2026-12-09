-- 0012: keep only the branch part of the AD organisation code (DESIGN §4 "0012").
--
-- extensionAttribute3 can be a company prefix + the branch code: "ACMES017" -> branch "S017",
-- "ACMEH090" (head office) -> "H090". app.auth.ldap.org_code_key() removes the prefix set in
-- LDAP_ORG_PREFIX, so ad_org_code / org_code hold the branch part only. A code of another company
-- (without our prefix) is left whole. A new database has no rows yet, so nothing is converted here.

COMMENT ON COLUMN branches.ad_org_code IS
    'branch part of AD extensionAttribute3, LDAP_ORG_PREFIX company prefix removed: ACMES017 -> S017 (0012)';
COMMENT ON COLUMN staff_users.org_code IS
    'branch part of AD extensionAttribute3 at the last login, company prefix removed (0012)';
