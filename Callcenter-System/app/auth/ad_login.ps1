# Called by app/auth/ldap.py. Reads one JSON request on stdin, writes one JSON result on stdout.
# The password arrives only on stdin; it is never echoed, logged or put in the result.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.DirectoryServices

function Out-Result($obj) {
    [Console]::Out.Write(($obj | ConvertTo-Json -Compress -Depth 4))
}

# AD stores these as Windows FILETIME (100 ns ticks since 1601).
$fileTimes = @('accountexpires', 'badpasswordtime', 'lastlogon', 'lastlogontimestamp', 'lastlogoff', 'pwdlastset', 'lockouttime')

function Format-Value([string]$name, $v) {
    if ($v -is [byte[]]) {
        if ($v.Length -eq 16 -and $name -like '*guid') { return ([System.Guid]::new($v)).ToString() }
        if ($name -eq 'objectsid') { return (New-Object System.Security.Principal.SecurityIdentifier($v, 0)).Value }
        return "<$($v.Length) bytes>"
    }
    if ($v -is [long] -and $fileTimes -contains $name) {
        if ($v -le 0 -or $v -eq [long]::MaxValue) { return "$v (never)" }
        return "$v ($([DateTime]::FromFileTime($v).ToString('yyyy-MM-dd HH:mm')))"
    }
    if ($v -is [System.__ComObject]) { return '<COM object>' }
    return [string]$v
}

# HRESULTs (0x8007xxxx) and AD sub-codes ("data xxx" in the extended error) that mean
# "this account cannot log in" rather than "AD is unreachable".
#   must_change: 773 must change password, 532 password expired
#   locked:      775 locked out
#   invalid:     52E bad user/password, 533 disabled, 701 account expired, 530/531 time/workstation
$mustChangeCodes = @(-2147022989, -2147023566)
$lockedCodes = @(-2147022987)
$invalidCodes = @(-2147023570, -2147023565, -2147023103)
$mustChangeSub = @('773', '532')
$lockedSub = @('775')
$invalidSub = @('52e', '533', '701', '530', '531')

try {
    $req = [Console]::In.ReadToEnd() | ConvertFrom-Json

    $auth = [System.DirectoryServices.AuthenticationTypes]::Secure
    if ($req.use_ssl) {
        $auth = $auth -bor [System.DirectoryServices.AuthenticationTypes]::SecureSocketsLayer
    } else {
        # Kerberos/NTLM with signing + sealing: the password is not sent in clear text on 389.
        $auth = $auth -bor [System.DirectoryServices.AuthenticationTypes]::Signing `
                      -bor [System.DirectoryServices.AuthenticationTypes]::Sealing
    }

    $path = "LDAP://$($req.host):$($req.port)/$($req.base_dn)"
    $entry = New-Object System.DirectoryServices.DirectoryEntry($path, "$($req.netbios)\$($req.username)", $req.password, $auth)
    $entry.RefreshCache()  # forces the bind: throws on a wrong password

    $timeout = [TimeSpan]::FromSeconds([double]$req.timeout)
    $searcher = New-Object System.DirectoryServices.DirectorySearcher($entry, $req.filter)
    $searcher.ClientTimeout = $timeout
    # An empty list loads every attribute that has a value.
    foreach ($a in $req.attributes) { [void]$searcher.PropertiesToLoad.Add($a) }
    $found = $searcher.FindOne()
    if (-not $found) {
        Out-Result @{ status = 'invalid' }
        exit 0
    }

    $attrs = @{}
    foreach ($name in $found.Properties.PropertyNames) {
        $out = @()
        foreach ($v in $found.Properties[$name]) { $out += (Format-Value $name $v) }
        $attrs[$name] = $out
    }

    Out-Result @{ status = 'ok'; attributes = $attrs }
} catch {
    $ex = $_.Exception
    while ($ex.InnerException) { $ex = $ex.InnerException }
    $sub = ''
    if ($ex -is [System.DirectoryServices.DirectoryServicesCOMException] -and
        $ex.ExtendedErrorMessage -match 'data ([0-9a-fA-F]{3})') {
        $sub = $Matches[1].ToLower()
    }
    if ($mustChangeCodes -contains $ex.HResult -or $mustChangeSub -contains $sub) {
        Out-Result @{ status = 'invalid'; reason = 'must_change' }
    } elseif ($lockedCodes -contains $ex.HResult -or $lockedSub -contains $sub) {
        Out-Result @{ status = 'invalid'; reason = 'locked' }
    } elseif ($invalidCodes -contains $ex.HResult -or $invalidSub -contains $sub) {
        Out-Result @{ status = 'invalid' }
    } else {
        Out-Result @{ status = 'unavailable'; error = ('{0:X8} {1}' -f $ex.HResult, $ex.Message.Trim()) }
    }
}
exit 0
