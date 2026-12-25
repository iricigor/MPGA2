#Requires -Version 7.0
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][guid] $TenantId,
    [guid] $AppId = [guid]::Empty,
    [ValidateNotNullOrEmpty()][string] $DisplayName = 'PhotoGalleryApp Clerk production',
    [switch] $CreateSecret,
    [switch] $RotateSecret,
    [string] $SecretOutputPath,
    [ValidateRange(1, 365)][int] $SecretLifetimeDays = 180
)

function Invoke-AzureCliJson {
    param([string[]] $Arguments)
    $output = & az @Arguments --only-show-errors --output json 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw "Azure CLI failed (exit $LASTEXITCODE). Check your explicit tenant login and directory permissions; no login is attempted by this script."
    }
    try { return ($output -join "`n" | ConvertFrom-Json -AsHashtable -ErrorAction Stop) }
    catch { throw 'Azure CLI returned invalid JSON. No token or raw response will be printed.' }
}

function Invoke-MicrosoftGraph {
    param([string] $Method, [string] $Uri, [hashtable] $Body)
    if (-not $Uri.StartsWith('https://graph.microsoft.com/v1.0/', [StringComparison]::Ordinal)) {
        throw 'Refusing a request outside Microsoft Graph v1.0 in the public cloud.'
    }
    $request = @{
        Method = $Method
        Uri = $Uri
        Headers = @{ Authorization = "Bearer $script:MicrosoftGraphToken" }
        ErrorAction = 'Stop'
        Verbose = $false
        Debug = $false
    }
    if ($null -ne $Body) {
        $request.ContentType = 'application/json'
        $request.Body = ConvertTo-Json -InputObject $Body -Depth 50 -Compress
    }
    try {
        $response = Invoke-RestMethod @request
        if ($null -ne $response) {
            return ($response | ConvertTo-Json -Depth 50 | ConvertFrom-Json -AsHashtable)
        }
    }
    catch {
        $status = $_.Exception.Response.StatusCode
        throw "Microsoft Graph $Method failed (HTTP $status). Configuration may be incomplete. Inspect the registration before rerunning; mutations are never retried automatically. Raw responses are suppressed."
    }
}

function Get-GraphCollection {
    param([string] $Uri)
    do {
        $page = Invoke-MicrosoftGraph -Method GET -Uri $Uri
        if (-not $page.ContainsKey('value')) { throw 'Microsoft Graph returned an incomplete collection.' }
        foreach ($item in $page.value) { $item }
        $Uri = $page['@odata.nextLink']
    } while ($Uri)
}

function Get-ClerkMicrosoftPatch {
    param([hashtable] $Application, [hashtable[]] $SignInPermissions)
    $callback = 'https://clerk.galleb.iric.online/v1/oauth_callback'
    $patch = @{}
    if ($Application.signInAudience -cne 'AzureADandPersonalMicrosoftAccount') {
        $patch.signInAudience = 'AzureADandPersonalMicrosoftAccount'
    }
    $web = if ($Application.web) { $Application.web.Clone() } else { @{} }
    $webChanged = $false
    if (@($web.redirectUris) -cnotcontains $callback) {
        $web.redirectUris = @($web.redirectUris | Where-Object { $null -ne $_ }) + $callback
        $webChanged = $true
    }
    if ($web.logoutUrl -cne $callback) { $web.logoutUrl = $callback; $webChanged = $true }
    $implicit = if ($web.implicitGrantSettings) { $web.implicitGrantSettings.Clone() } else { @{} }
    foreach ($flag in @('enableAccessTokenIssuance', 'enableIdTokenIssuance')) {
        if ($implicit[$flag] -ne $true) { $implicit[$flag] = $true; $webChanged = $true }
    }
    $web.implicitGrantSettings = $implicit
    if ($webChanged) { $patch.web = $web }

    $api = if ($Application.api) { $Application.api.Clone() } else { @{} }
    if ($api.acceptMappedClaims -ne $true -or $api.requestedAccessTokenVersion -ne 2) {
        $api.acceptMappedClaims = $true
        $api.requestedAccessTokenVersion = 2
        $patch.api = $api
    }
    $optional = if ($Application.optionalClaims) { $Application.optionalClaims.Clone() } else { @{} }
    $claimsChanged = $false
    foreach ($type in @('idToken', 'accessToken')) {
        $claims = @($optional[$type] | Where-Object { $null -ne $_ })
        foreach ($name in @('email', 'xms_edov')) {
            if (@($claims | Where-Object { $_.name -ceq $name }).Count -eq 0) {
                $claims += @{ name = $name; source = $null; essential = $false; additionalProperties = @() }
                $claimsChanged = $true
            }
        }
        $optional[$type] = $claims
    }
    if ($claimsChanged) { $patch.optionalClaims = $optional }

    $resources = @($Application.requiredResourceAccess | Where-Object { $null -ne $_ })
    $graphResources = @($resources | Where-Object { $_.resourceAppId -eq '00000003-0000-0000-c000-000000000000' })
    if ($graphResources.Count -gt 1) { throw 'Duplicate Microsoft Graph permission entries; resolve the manifest manually.' }
    $graph = if ($graphResources.Count) { $graphResources[0].Clone() } else {
        @{ resourceAppId = '00000003-0000-0000-c000-000000000000'; resourceAccess = @() }
    }
    $access = @($graph.resourceAccess | Where-Object { $null -ne $_ })
    $permissionsChanged = $false
    foreach ($permission in $SignInPermissions) {
        if (@($access | Where-Object { $_.id -eq $permission.id -and $_.type -eq 'Scope' }).Count -eq 0) {
            $access += @{ id = $permission.id; type = 'Scope' }
            $permissionsChanged = $true
        }
    }
    if ($permissionsChanged) {
        $graph.resourceAccess = $access
        $patch.requiredResourceAccess = @($resources | Where-Object { $_.resourceAppId -ne $graph.resourceAppId }) + $graph
    }
    return $patch
}

function Get-MicrosoftApplication {
    param([string] $ObjectId)
    $select = 'id,appId,displayName,tags,signInAudience,web,api,optionalClaims,requiredResourceAccess,passwordCredentials'
    $application = Invoke-MicrosoftGraph -Method GET -Uri "https://graph.microsoft.com/v1.0/applications/$ObjectId`?`$select=$select"
    if (-not $application.id -or -not $application.appId -or -not $application.ContainsKey('passwordCredentials')) {
        throw 'Microsoft Graph returned an incomplete application (including credential metadata).'
    }
    return $application
}

function Invoke-ClerkMicrosoftSetup {
    [CmdletBinding(SupportsShouldProcess)]
    param(
        [Parameter(Mandatory)][guid] $TenantId,
        [guid] $AppId = [guid]::Empty,
        [string] $DisplayName = 'PhotoGalleryApp Clerk production',
        [switch] $CreateSecret,
        [switch] $RotateSecret,
        [string] $SecretOutputPath,
        [ValidateRange(1, 365)][int] $SecretLifetimeDays = 180
    )
    $ErrorActionPreference = 'Stop'
    if ($TenantId -eq [guid]::Empty) { throw 'Select a non-empty tenant GUID.' }
    if ($CreateSecret -and $RotateSecret) { throw 'Choose either CreateSecret or RotateSecret, not both.' }
    $secretRequested = $CreateSecret -or $RotateSecret
    if ($secretRequested -and (-not $IsWindows)) { throw 'Secret export requires Windows DPAPI and PowerShell 7.' }
    if ($secretRequested -and -not $SecretOutputPath) { throw 'Explicit secret creation requires SecretOutputPath outside the checkout.' }
    if (-not $secretRequested -and $SecretOutputPath) { throw 'SecretOutputPath requires CreateSecret or RotateSecret.' }
    if ($secretRequested) {
        $fullSecretPath = [IO.Path]::GetFullPath($SecretOutputPath)
        $parent = Split-Path -Parent $fullSecretPath
        if (-not (Test-Path -LiteralPath $parent -PathType Container)) { throw 'Create the private secret output directory first.' }
        $repoRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot)).TrimEnd('\') + '\'
        if ($fullSecretPath.StartsWith($repoRoot, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Secret output must be outside this repository checkout.'
        }
        if (Test-Path -LiteralPath $fullSecretPath) { throw 'Secret output already exists; it will never be overwritten.' }
    }
    if (-not (Get-Command az -ErrorAction SilentlyContinue)) { throw 'Install Azure CLI first. The script does not install tools or sign in.' }
    if ((Invoke-AzureCliJson -Arguments @('cloud', 'show')).name -ne 'AzureCloud') {
        throw 'Only AzureCloud (public Microsoft Graph) is supported.'
    }
    $token = Invoke-AzureCliJson -Arguments @('account', 'get-access-token', '--tenant', "$TenantId", '--resource-type', 'ms-graph')
    if ($token.tenant -ne "$TenantId" -or -not $token.accessToken) {
        throw 'Azure CLI did not return a Graph token for the explicitly selected tenant.'
    }
    $script:MicrosoftGraphToken = $token.accessToken
    $token = $null
    try {
        $marker = 'MPGA2:Clerk:production:Microsoft'
        $filter = if ($AppId -ne [guid]::Empty) { "appId eq '$AppId'" } else {
            "displayName eq '$($DisplayName.Replace("'", "''"))'"
        }
        $matches = @(Get-GraphCollection -Uri "https://graph.microsoft.com/v1.0/applications?`$filter=$([uri]::EscapeDataString($filter))&`$select=id,appId,displayName,tags")
        if ($matches.Count -gt 1) { throw 'Multiple registrations match. Select an explicit AppId; nothing was changed.' }
        if ($AppId -ne [guid]::Empty -and $matches.Count -eq 0) { throw 'AppId was not found in the selected tenant; nothing was created.' }
        if ($AppId -eq [guid]::Empty -and $matches.Count -and @($matches[0].tags) -cnotcontains $marker) {
            throw 'An unmarked registration already uses this name. Review it and supply AppId to explicitly adopt it, or choose a unique DisplayName.'
        }
        $application = if ($matches.Count) { Get-MicrosoftApplication -ObjectId $matches[0].id } else { @{} }
        $credentials = @($application.passwordCredentials | Where-Object { $null -ne $_ })
        if ($CreateSecret -and $credentials.Count) {
            throw 'A password credential already exists (possibly expired). Ordinary reruns never create another; use explicit RotateSecret after inspection.'
        }
        if ($RotateSecret -and -not $credentials.Count) { throw 'No existing password credential to rotate. Use CreateSecret instead.' }

        $principals = @(Get-GraphCollection -Uri "https://graph.microsoft.com/v1.0/servicePrincipals?`$filter=appId%20eq%20%2700000003-0000-0000-c000-000000000000%27&`$select=oauth2PermissionScopes")
        if ($principals.Count -ne 1) { throw 'Cannot resolve the Microsoft Graph sign-in permission catalog.' }
        $permissions = foreach ($name in @('openid', 'profile', 'email')) {
            $scope = @($principals[0].oauth2PermissionScopes | Where-Object { $_.value -ceq $name -and $_.isEnabled })
            if ($scope.Count -ne 1 -or -not $scope[0].id) { throw "Cannot resolve enabled Graph scope $name." }
            @{ id = $scope[0].id; type = 'Scope' }
        }
        $patch = Get-ClerkMicrosoftPatch -Application $application -SignInPermissions $permissions
        $allowed = @($permissions.id)
        foreach ($resource in $application.requiredResourceAccess) {
            foreach ($access in $resource.resourceAccess) {
                if ($resource.resourceAppId -ne '00000003-0000-0000-c000-000000000000' -or $access.type -ne 'Scope' -or $access.id -notin $allowed) {
                    Write-Warning 'Existing non-sign-in permissions are preserved. Prefer a dedicated registration; review broader consent manually.'
                }
            }
        }
        $changed = -not $matches.Count -or $patch.Count -gt 0
        if (($changed -or $secretRequested) -and -not $PSCmdlet.ShouldProcess("$TenantId / $DisplayName", 'Reconcile Clerk Microsoft registration and, only if explicitly requested, add a password')) {
            return [pscustomobject]@{ Status = 'NotApplied'; TenantId = "$TenantId"; AppId = $application.appId }
        }
        if (-not $matches.Count) {
            $patch.displayName = $DisplayName
            $patch.tags = @($marker)
            $created = Invoke-MicrosoftGraph -Method POST -Uri 'https://graph.microsoft.com/v1.0/applications' -Body $patch
            if (-not $created.id -or -not $created.appId) { throw 'Creation was not confirmed. Inspect Entra before rerunning; do not blindly retry.' }
            $application = Get-MicrosoftApplication -ObjectId $created.id
        }
        elseif ($patch.Count) {
            $null = Invoke-MicrosoftGraph -Method PATCH -Uri "https://graph.microsoft.com/v1.0/applications/$($application.id)" -Body $patch
            $application = Get-MicrosoftApplication -ObjectId $application.id
        }
        if ((Get-ClerkMicrosoftPatch -Application $application -SignInPermissions $permissions).Count) {
            throw 'Read-back does not yet match the required configuration. No secret was created. Inspect Entra before rerunning.'
        }
        if ($secretRequested) {
            # Reserve without overwrite before creating a one-time credential.
            $stream = [IO.File]::Open($fullSecretPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
            try {
                $expires = [datetimeoffset]::UtcNow.AddDays($SecretLifetimeDays).ToString('o')
                $credential = Invoke-MicrosoftGraph -Method POST -Uri "https://graph.microsoft.com/v1.0/applications/$($application.id)/addPassword" -Body @{
                    passwordCredential = @{ displayName = 'Clerk production'; endDateTime = $expires }
                }
                if (-not $credential.secretText -or -not $credential.keyId -or -not $credential.endDateTime) {
                    throw 'Password creation returned incomplete data.'
                }
                $exportedKeyId = $credential.keyId
                $export = [pscustomobject]@{
                    TenantId = "$TenantId"
                    AppId = $application.appId
                    KeyId = $credential.keyId
                    ExpiresUtc = $credential.endDateTime
                    Secret = ConvertTo-SecureString -String $credential.secretText -AsPlainText -Force
                }
                $bytes = [Text.Encoding]::UTF8.GetBytes([System.Management.Automation.PSSerializer]::Serialize($export))
                $stream.Write($bytes, 0, $bytes.Length)
                $stream.Flush($true)
                $credential = $null
                $export = $null
            }
            catch {
                throw "Secret creation/export was not fully confirmed. Inspect Entra and the reserved encrypted file before any retry; a new credential may exist. Existing credentials were not removed. No secret value will be printed."
            }
            finally { $stream.Dispose() }
            $application = Get-MicrosoftApplication -ObjectId $application.id
            if (@($application.passwordCredentials | Where-Object { $_.keyId -eq $exportedKeyId }).Count -ne 1) {
                throw 'The exported password was not confirmed in Entra. Inspect the encrypted file and registration before retrying.'
            }
            foreach ($existing in $credentials) {
                if (@($application.passwordCredentials | Where-Object { $_.keyId -eq $existing.keyId }).Count -ne 1) {
                    throw 'An existing credential disappeared during the operation. Inspect concurrent changes; no credentials were removed by this script.'
                }
            }
        }
        foreach ($credential in $application.passwordCredentials) {
            if ([datetimeoffset]$credential.endDateTime -le [datetimeoffset]::UtcNow.AddDays(30)) {
                Write-Warning "Password $($credential.keyId) expires at $($credential.endDateTime). Renew explicitly and update Clerk before expiry."
            }
        }
        [pscustomobject]@{
            Status = if ($changed) { 'Configured' } elseif ($secretRequested) { 'SecretAdded' } else { 'Unchanged' }
            TenantId = "$TenantId"
            AppId = $application.appId
            ObjectId = $application.id
            RedirectUri = 'https://clerk.galleb.iric.online/v1/oauth_callback'
            SecretCreated = [bool]$secretRequested
            Credentials = @($application.passwordCredentials | ForEach-Object {
                [pscustomobject]@{ KeyId = $_.keyId; ExpiresUtc = $_.endDateTime }
            })
        }
    }
    finally { $script:MicrosoftGraphToken = $null }
}

if ($MyInvocation.InvocationName -ne '.') {
    Invoke-ClerkMicrosoftSetup @PSBoundParameters
}
