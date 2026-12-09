-- 0010: a staff member's branch comes from the organisation code in AD (DESIGN §4 "0010").
--
-- AD attribute extensionAttribute3 holds the code of the unit a person belongs to, e.g. "ACMES017"
-- (ACME = the company, S017 = the branch). It is a code, so it does not change when a branch is
-- renamed and cannot differ by spelling or spacing the way physicalDeliveryOfficeName (the office
-- name, branches.ad_office_name) can.
--
--   branches.ad_org_code    the whole code as AD writes it, upper case. NULL = not set: the branch
--                           is then matched by ad_office_name as before.
--   staff_users.org_code    the person's extensionAttribute3, copied from AD at every login like
--                           department and office (shown to Admin; the branch itself is branch_id).
--
-- Rule (app/auth/ldap.py, app/repositories/staff.py): the branch whose ad_org_code equals the
-- person's code; if no branch has that code, the branch whose ad_office_name equals their office.

ALTER TABLE branches
    ADD COLUMN ad_org_code text UNIQUE
        CHECK (ad_org_code <> '' AND ad_org_code = upper(btrim(ad_org_code)));

ALTER TABLE staff_users
    ADD COLUMN org_code text CHECK (char_length(org_code) <= 64);
