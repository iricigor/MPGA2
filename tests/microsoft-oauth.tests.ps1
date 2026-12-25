#Requires -Version 7.0
$ErrorActionPreference = 'Stop'
$tenant = '11111111-1111-1111-1111-111111111111'
. "$PSScriptRoot\..\scripts\Set-ClerkMicrosoftOAuth.ps1" -TenantId $tenant

function Assert-True {
    param([bool] $Condition, [string] $Message)
    if (-not $Condition) { throw $Message }
}
function Assert-Fails {
    param([scriptblock] $Action, [string] $Message)
    try { & $Action | Out-Null } catch {
        if ($_.Exception.Message -notlike "*$Message*") { throw }
        return
    }
    throw "Expected failure containing: $Message"
}
function Reset-Fixture {
    $script:applications = @()
    $script:mutations = @()
    $script:ambiguous = $false
    $script:wrongTenant = $false
    $script:ignorePatch = $false
    $script:failPassword = $false
    $script:scopes = @(
        @{ id = 'openid-id'; value = 'openid'; isEnabled = $true },
        @{ id = 'profile-id'; value = 'profile'; isEnabled = $true },
        @{ id = 'email-id'; value = 'email'; isEnabled = $true }
    )
}
function Get-Command {
    param([string] $Name, [string] $ErrorAction)
    if ($Name -eq 'az') { return @{ Name = 'mock-az' } }
    Microsoft.PowerShell.Core\Get-Command -Name $Name
}
function Invoke-AzureCliJson {
    param([string[]] $Arguments)
    if ($Arguments[0] -eq 'cloud') { return @{ name = 'AzureCloud' } }
    Assert-True ($Arguments -contains $tenant) 'Explicit tenant missing from CLI arguments'
    return @{ tenant = if ($script:wrongTenant) { 'wrong' } else { $tenant }; accessToken = 'mock-token' }
}
function Invoke-MicrosoftGraph {
    param([string] $Method, [string] $Uri, [hashtable] $Body)
    if ($Method -ne 'GET') { $script:mutations += @{ Method = $Method; Uri = $Uri; Body = $Body } }
    if ($Uri.Contains('/servicePrincipals?')) { return @{ value = @(@{ oauth2PermissionScopes = $script:scopes }) } }
    if ($Uri.Contains('/applications?')) {
        if ($script:ambiguous) { return @{ value = @(@{ id = 'one' }, @{ id = 'two' }) } }
        return @{ value = $script:applications }
    }
    if ($Method -eq 'POST' -and $Uri.EndsWith('/applications')) {
        $application = $Body.Clone()
        $application.id = 'object-id'
        $application.appId = '22222222-2222-2222-2222-222222222222'
        $application.passwordCredentials = @()
        $script:applications = @($application)
        return $application
    }
    if ($Method -eq 'PATCH') {
        if (-not $script:ignorePatch) {
            foreach ($key in $Body.Keys) { $script:applications[0][$key] = $Body[$key] }
        }
        return
    }
    if ($Uri.EndsWith('/addPassword')) {
        if ($script:failPassword) { throw 'Simulated unconfirmed password request' }
        $credential = @{ keyId = "new-key-$(@($script:applications[0].passwordCredentials).Count)"; secretText = 'mock-secret-only'; endDateTime = $Body.passwordCredential.endDateTime }
        $script:applications[0].passwordCredentials += @{ keyId = $credential.keyId; endDateTime = $credential.endDateTime }
        return $credential
    }
    return $script:applications[0]
}

Reset-Fixture
$first = Invoke-ClerkMicrosoftSetup -TenantId $tenant
Assert-True ($first.Status -eq 'Configured') 'Initial registration not configured'
Assert-True ($script:mutations.Count -eq 1 -and $script:mutations[0].Method -eq 'POST') 'Unexpected initial mutations'
$app = $script:applications[0]
Assert-True ($app.signInAudience -eq 'AzureADandPersonalMicrosoftAccount') 'Personal and organizational audience missing'
Assert-True ($app.api.requestedAccessTokenVersion -eq 2 -and $app.api.acceptMappedClaims) 'OpenID settings missing'
Assert-True ($app.web.implicitGrantSettings.enableIdTokenIssuance -and $app.web.implicitGrantSettings.enableAccessTokenIssuance) 'Token issuance missing'
Assert-True ($app.web.logoutUrl -ceq $first.RedirectUri) 'Logout callback differs'
Assert-True (@($app.requiredResourceAccess[0].resourceAccess).Count -eq 3) 'Unexpected sign-in permissions'
foreach ($type in @('idToken', 'accessToken')) {
    Assert-True (@($app.optionalClaims[$type].name) -contains 'email') 'Email claim missing'
    Assert-True (@($app.optionalClaims[$type].name) -contains 'xms_edov') 'Verified-email claim missing'
}
$script:mutations = @()
$second = Invoke-ClerkMicrosoftSetup -TenantId $tenant
Assert-True ($second.Status -eq 'Unchanged' -and $script:mutations.Count -eq 0) 'Rerun must not mutate or create a password'

$app.web.redirectUris = @('https://unrelated.example/callback')
$app.web.homePageUrl = 'https://unrelated.example'
$app.api.knownClientApplications = @('other-client')
$app.optionalClaims.saml2Token = @(@{ name = 'groups' })
$app.optionalClaims.idToken += @{ name = 'custom'; essential = $true }
$app.requiredResourceAccess += @{ resourceAppId = 'other-api'; resourceAccess = @(@{ id = 'other-scope'; type = 'Scope' }) }
$app.passwordCredentials = @(@{ keyId = 'old-key'; endDateTime = [datetimeoffset]::UtcNow.AddDays(90).ToString('o') })
$app.tags += 'unrelated-tag'
$result = Invoke-ClerkMicrosoftSetup -TenantId $tenant -WarningAction SilentlyContinue
Assert-True ($script:mutations.Count -eq 1 -and $script:mutations[0].Method -eq 'PATCH') 'Expected only a configuration patch'
Assert-True ($app.web.redirectUris -contains 'https://unrelated.example/callback') 'Existing redirect lost'
Assert-True ($app.web.homePageUrl -eq 'https://unrelated.example') 'Existing Web property lost'
Assert-True ($app.api.knownClientApplications -contains 'other-client') 'Existing API configuration lost'
Assert-True ($app.optionalClaims.saml2Token[0].name -eq 'groups') 'SAML claims lost'
Assert-True ($app.optionalClaims.idToken.name -contains 'custom') 'Custom claim lost'
Assert-True ($app.requiredResourceAccess.resourceAppId -contains 'other-api') 'Other API permission lost'
Assert-True ($app.tags -contains 'unrelated-tag' -and $app.passwordCredentials[0].keyId -eq 'old-key') 'Unrelated app data lost'
$script:mutations = @()
Assert-Fails { Invoke-ClerkMicrosoftSetup -TenantId $tenant -CreateSecret -SecretOutputPath "$env:TEMP\unused-oauth-secret.xml" } 'already exists (possibly expired)'
Assert-True ($script:mutations.Count -eq 0) 'CreateSecret must not duplicate credentials'

Reset-Fixture
Invoke-ClerkMicrosoftSetup -TenantId $tenant -WhatIf | Out-Null
Assert-True ($script:mutations.Count -eq 0) 'WhatIf performed a mutation'
$script:ambiguous = $true
Assert-Fails { Invoke-ClerkMicrosoftSetup -TenantId $tenant } 'Multiple registrations match'
Assert-True ($script:mutations.Count -eq 0) 'Ambiguous selection mutated'
Reset-Fixture
$script:wrongTenant = $true
Assert-Fails { Invoke-ClerkMicrosoftSetup -TenantId $tenant } 'explicitly selected tenant'
Assert-True ($script:mutations.Count -eq 0) 'Wrong tenant mutated'
Reset-Fixture
Assert-Fails { Invoke-ClerkMicrosoftSetup -TenantId $tenant -AppId '22222222-2222-2222-2222-222222222222' } 'not found'
Assert-Fails { Invoke-ClerkMicrosoftSetup -TenantId $tenant -RotateSecret -SecretOutputPath "$env:TEMP\unused-oauth-secret.xml" } 'No existing password'
$script:applications = @(@{ id = 'object-id'; appId = '22222222-2222-2222-2222-222222222222'; tags = @(); passwordCredentials = @() })
Assert-Fails { Invoke-ClerkMicrosoftSetup -TenantId $tenant } 'unmarked registration'
$script:ignorePatch = $true
Assert-Fails { Invoke-ClerkMicrosoftSetup -TenantId $tenant -AppId '22222222-2222-2222-2222-222222222222' } 'Read-back'

if ($IsWindows) {
    Reset-Fixture
    $path = Join-Path ([IO.Path]::GetTempPath()) ("oauth-test-$([guid]::NewGuid()).xml")
    try {
        $result = Invoke-ClerkMicrosoftSetup -TenantId $tenant -CreateSecret -SecretOutputPath $path -SecretLifetimeDays 45
        $stored = Import-Clixml -LiteralPath $path
        Assert-True ($stored.Secret -is [securestring]) 'Export is not a SecureString'
        Assert-True ((Get-Content -LiteralPath $path -Raw) -notmatch 'mock-secret-only') 'Plaintext secret in file'
        Assert-True (($result | ConvertTo-Json -Depth 10) -notmatch 'mock-secret-only') 'Plaintext secret in output'
        Assert-True ([Math]::Abs(([datetimeoffset]$stored.ExpiresUtc - [datetimeoffset]::UtcNow).TotalDays - 45) -lt 0.01) 'Explicit expiry not honored'
        Assert-Fails { Invoke-ClerkMicrosoftSetup -TenantId $tenant -RotateSecret -SecretOutputPath $path } 'never be overwritten'
        Remove-Item -LiteralPath $path
        $oldKey = $stored.KeyId
        Invoke-ClerkMicrosoftSetup -TenantId $tenant -RotateSecret -SecretOutputPath $path | Out-Null
        Assert-True ($script:applications[0].passwordCredentials.keyId -contains $oldKey) 'Rotation removed existing credential'
        Assert-True (@($script:applications[0].passwordCredentials).Count -eq 2) 'Rotation did not append'
        Remove-Item -LiteralPath $path
        $script:failPassword = $true
        Assert-Fails { Invoke-ClerkMicrosoftSetup -TenantId $tenant -RotateSecret -SecretOutputPath $path } 'not fully confirmed'
        Assert-True (@($script:mutations | Where-Object { $_.Uri.EndsWith('/addPassword') }).Count -eq 3) 'Password failure was retried'
    }
    finally {
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path }
    }
}
Write-Output 'Microsoft OAuth mocked checks passed.'
