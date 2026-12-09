-- 0013: staff_users columns that did not match what AD gives (DESIGN §4 "0013").
--
-- Checked against a real AD record (owner's sheet "LDAP ad", 2026-11-12):
--
--   email     came from AD `mail`, which branch staff do not have (the record had only
--             userPrincipalName). The column stayed empty, and nothing in the system sends mail
--             to staff (alerts are in the web page only, DESIGN §1). Dropped: no need to keep
--             personal data we do not use (PDPA). The emails stored so far are deleted with it.
--   org_code  AD allows extensionAttribute3 up to 1024 characters; the CHECK from 0010 allowed 64,
--             so a longer value would have made the login fail. The limit now matches AD.
--
-- Not changed: name_th stays one column ("first last" from msDS-PhoneticFirstName +
-- msDS-PhoneticLastName); it is only shown, never split.

ALTER TABLE staff_users DROP COLUMN email;

ALTER TABLE staff_users
    DROP CONSTRAINT staff_users_org_code_check,
    ADD CONSTRAINT staff_users_org_code_check CHECK (char_length(org_code) <= 1024);

COMMENT ON COLUMN staff_users.org_code IS
    'branch part of AD extensionAttribute3 at the last login, company prefix removed (0012); up to 1024 like AD (0013)';
