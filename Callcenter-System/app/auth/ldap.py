"""Staff login against Active Directory (any AD domain, set in .env).

Backend: Windows built-in .NET System.DirectoryServices, run through PowerShell
(`ad_login.ps1`, same family as `[adsisearcher]`). Nothing to install, Windows only.
The user's own credentials do the bind, so the service account is not needed here.

Env (one LDAP_HOST_<KEY> + LDAP_DOMAIN_<KEY> pair per AD domain):
    LDAP_HOST_EX, LDAP_DOMAIN_EX   (EX = any short key; add more pairs for more domains)
    LDAP_ORG_PREFIX   optional company prefix cut off extensionAttribute3 ("ACMES017" -> "S017")
    LDAP_USE_SSL (default true), LDAP_PORT (default 636 / 389), LDAP_TIMEOUT (seconds, default 5)
    LDAP_SERVICE_USER, LDAP_SERVICE_PASSWORD   optional, unused by this backend

AD only proves who the person is and gives their department and branch code. The role is kept
in our database since migration 0011 (staff_users.role + role_rules, app/repositories/staff.py);
ROLE_CHECK / ROLE_ADMIN_DEPARTMENTS / ROLE_STAFF_DEPARTMENTS are no longer read.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import subprocess
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path

USER_ATTRIBUTES = (
    "objectGUID",
    "sAMAccountName",
    "displayName",
    "employeeID",
    "mail",
    "msDS-PhoneticFirstName",
    "msDS-PhoneticLastName",
    "department",
    "title",
    "physicalDeliveryOfficeName",
    "extensionAttribute3",
    "memberOf",
)

# The organisation code of the unit a person belongs to, e.g. "ACMES017" (ACME = the company,
# S017 = the branch). Only the branch part is kept and matched: "ACMES017" -> "S017", "ACMEH090"
# (head office) -> "H090" = store.ad_org_code (migrations 0012, 0014). The company prefix comes
# from LDAP_ORG_PREFIX (unset = the code is kept whole).
ORG_CODE_ATTRIBUTE = "extensionAttribute3"


def org_company_prefix() -> str:
    return os.environ.get("LDAP_ORG_PREFIX", "").strip().upper()


# Enabled user accounts only (bit 2 of userAccountControl = disabled).
USER_FILTER = (
    "(&(objectCategory=person)(objectClass=user)"
    "(!(userAccountControl:1.2.840.113556.1.4.803:=2))"
    "(sAMAccountName={username}))"
)

_SCRIPT = Path(__file__).with_name("ad_login.ps1")


class LdapConfigError(RuntimeError):
    """Env is missing or invalid; the app should refuse to start."""


class InvalidCredentials(Exception):
    """Wrong username/password, unknown, disabled or expired account."""


class PasswordChangeRequired(InvalidCredentials):
    """AD requires a new password first (never set, or expired). Change it in Windows, then retry."""


class AccountLocked(InvalidCredentials):
    """AD locked the account after too many wrong passwords."""


class LdapUnavailable(Exception):
    """AD cannot be reached, or the login backend failed."""


@dataclass(frozen=True)
class LdapDomain:
    key: str  # env suffix: EX
    host: str  # example.local
    netbios: str  # EXAMPLE

    @property
    def base_dn(self) -> str:
        return ",".join(f"DC={part}" for part in self.host.split("."))


@dataclass(frozen=True)
class LdapConfig:
    domains: dict[str, LdapDomain] = field(default_factory=dict)
    use_ssl: bool = True
    port: int = 636
    timeout: int = 5
    service_user: str = ""
    service_password: str = field(default="", repr=False)


@dataclass(frozen=True)
class AdUser:
    guid: str  # objectGUID: stable id (usernames can be reused)
    domain: str  # netbios name
    username: str
    employee_id: str | None
    display_name: str | None
    name_th: str | None
    department: str | None
    title: str | None
    office: str | None
    groups: tuple[str, ...]  # direct memberOf DNs (display only; not used for the role)
    org_code: str | None = None  # extensionAttribute3 as org_code_key(): the branch part, e.g. "S017"
    email: str | None = None  # AD `mail`; branch staff often have none (staff_users.email, 0014)
    # Every attribute AD returned (lower-case names), only when authenticate(all_attributes=True).
    raw: Mapping[str, tuple[str, ...]] = field(default_factory=dict, compare=False)


def escape_filter_chars(value: str) -> str:
    """RFC 4515 escaping for a value placed inside an LDAP filter."""
    return "".join(f"\\{ord(c):02x}" if c in "\\*()\x00" else c for c in value)


# AD `department` is a section name with the branch code appended, e.g.
# "Customer Service Section(RSP)", "Maintenance Section (FSM)", or cut at 64 chars as
# "...Sales Section(HY+". Only an upper-case code of 2-5 letters/digits (or its cut-off
# start) is a branch code; "(Inspection & Survey)" or "(MA SA)" are part of the name.
_BRANCH_SUFFIX = re.compile(r"\s*\((?:[A-Z0-9]{2,5}\)|[A-Z0-9]{0,4}\+)$")
_SPACES = re.compile(r"\s+")


def department_key(value: str | None) -> str:
    """Department name as role_rules.department stores it: branch code removed, spaces collapsed.

    "Customer Service Section(RSP)" -> "Customer Service Section". The branch itself
    comes from extensionAttribute3 / physicalDeliveryOfficeName, not from this suffix (DESIGN §4.10).
    """
    name = _SPACES.sub(" ", value or "").strip()
    return _BRANCH_SUFFIX.sub("", name).strip()


def org_code_key(value: str | None) -> str | None:
    """extensionAttribute3 the way store.ad_org_code stores it: trimmed, upper case, company
    prefix LDAP_ORG_PREFIX removed ("ACMES017" -> "S017", "acmeh090" -> "H090"); None = empty.

    Only our own company's prefix is removed: a code of another company stays whole, so it can
    never land on one of our branches with the same number.
    """
    code = (value or "").strip().upper()
    prefix = org_company_prefix()
    if prefix and code.startswith(prefix) and len(code) > len(prefix):
        code = code[len(prefix):]
    return code or None


def load_ldap_config(env: Mapping[str, str] = os.environ) -> LdapConfig:
    missing: list[str] = []

    domains: dict[str, LdapDomain] = {}
    for name, value in env.items():
        if not name.startswith("LDAP_HOST_"):
            continue
        key = name.removeprefix("LDAP_HOST_").upper()
        netbios = env.get(f"LDAP_DOMAIN_{key}", "").strip()
        if not netbios:
            missing.append(f"LDAP_DOMAIN_{key}")
            continue
        domains[key] = LdapDomain(key=key, host=value.strip(), netbios=netbios.upper())
    if not domains:
        missing.append("LDAP_HOST_<KEY>")

    if missing:
        raise LdapConfigError("missing LDAP env: " + ", ".join(missing))

    use_ssl = env.get("LDAP_USE_SSL", "true").strip().lower() in ("1", "true", "yes")
    try:
        port = int(env.get("LDAP_PORT") or (636 if use_ssl else 389))
        timeout = int(env.get("LDAP_TIMEOUT") or 5)
    except ValueError as exc:
        raise LdapConfigError(f"invalid LDAP_PORT/LDAP_TIMEOUT: {exc}") from exc

    return LdapConfig(
        domains=domains,
        use_ssl=use_ssl,
        port=port,
        timeout=timeout,
        service_user=env.get("LDAP_SERVICE_USER", "").strip(),
        # Not stripped: a password may legitimately contain spaces.
        service_password=env.get("LDAP_SERVICE_PASSWORD", ""),
    )


def resolve_domain(config: LdapConfig, domain_key: str | None, username: str) -> tuple[LdapDomain, str]:
    """Pick the AD domain from a login form value, or from `DOMAIN\\user`."""
    username = username.strip()
    if "\\" in username:
        netbios, username = username.split("\\", 1)
        for domain in config.domains.values():
            if domain.netbios == netbios.strip().upper():
                return domain, username.strip()
        raise InvalidCredentials()
    domain = config.domains.get((domain_key or "").strip().upper())
    if domain is None:
        raise InvalidCredentials()
    return domain, username


def _run_ad_script(payload: dict, timeout: int) -> dict:
    if os.name != "nt":
        raise LdapUnavailable("this AD login backend needs Windows (.NET System.DirectoryServices)")
    script = _SCRIPT.read_text(encoding="utf-8")
    # -EncodedCommand is not subject to the script execution policy; the request goes on stdin
    # so the password never appears in the process command line.
    encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
    try:
        proc = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
            input=json.dumps(payload).encode("ascii"),
            capture_output=True,
            timeout=timeout + 20,  # PowerShell start-up + bind + searches
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise LdapUnavailable(f"AD login backend failed: {exc.__class__.__name__}") from exc

    out = proc.stdout.decode("utf-8-sig", errors="replace").strip()
    try:
        return json.loads(out)
    except ValueError:
        err = proc.stderr.decode(errors="replace").strip()[:300]
        raise LdapUnavailable(f"unexpected output from AD login backend (exit {proc.returncode}): {err}") from None


def _first(attrs: Mapping[str, object], name: str) -> str | None:
    value = attrs.get(name.lower())
    if isinstance(value, (list, tuple)):
        value = value[0] if value else None
    if value is None:
        return None
    return str(value).strip() or None


def authenticate(
    config: LdapConfig,
    domain_key: str | None,
    username: str,
    password: str,
    *,
    all_attributes: bool = False,
) -> AdUser:
    """Bind as the user and read their AD record. The role is decided later, from our database."""
    domain, username = resolve_domain(config, domain_key, username)
    # An empty password would be an anonymous/current-user bind; never send it.
    if not username or not password:
        raise InvalidCredentials()

    escaped = escape_filter_chars(username)
    result = _run_ad_script(
        {
            "host": domain.host,
            "netbios": domain.netbios,
            "base_dn": domain.base_dn,
            "port": config.port,
            "use_ssl": config.use_ssl,
            "timeout": config.timeout,
            "username": username,
            "password": password,
            "filter": USER_FILTER.format(username=escaped),
            "attributes": [] if all_attributes else list(USER_ATTRIBUTES),
        },
        config.timeout,
    )

    status = result.get("status")
    if status == "invalid":
        reason = result.get("reason")
        if reason == "must_change":
            raise PasswordChangeRequired()
        if reason == "locked":
            raise AccountLocked()
        raise InvalidCredentials()
    if status != "ok":
        raise LdapUnavailable(f"AD error on {domain.host}: {result.get('error') or status}")

    attrs = {
        k.lower(): tuple(str(x) for x in (v if isinstance(v, list) else [v]))
        for k, v in (result.get("attributes") or {}).items()
    }
    groups = attrs.get("memberof") or ()
    first_th, last_th = _first(attrs, "msDS-PhoneticFirstName"), _first(attrs, "msDS-PhoneticLastName")
    department = _first(attrs, "department")
    office = _first(attrs, "physicalDeliveryOfficeName")
    org_code = org_code_key(_first(attrs, ORG_CODE_ATTRIBUTE))
    return AdUser(
        guid=_first(attrs, "objectGUID") or "",
        domain=domain.netbios,
        username=_first(attrs, "sAMAccountName") or username,
        employee_id=_first(attrs, "employeeID"),
        display_name=_first(attrs, "displayName"),
        name_th=" ".join(p for p in (first_th, last_th) if p) or None,
        department=department,
        title=_first(attrs, "title"),
        office=office,
        groups=groups,
        org_code=org_code,
        email=(_first(attrs, "mail") or "").strip()[:256] or None,
        raw=attrs if all_attributes else {},
    )


async def authenticate_async(
    config: LdapConfig,
    domain_key: str | None,
    username: str,
    password: str,
    *,
    all_attributes: bool = False,
) -> AdUser:
    """For `async def` endpoints: a login blocks 1–3 s (PowerShell start-up), so run it in a thread."""
    return await asyncio.to_thread(
        authenticate,
        config,
        domain_key,
        username,
        password,
        all_attributes=all_attributes,
    )
