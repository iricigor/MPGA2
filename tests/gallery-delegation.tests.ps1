#Requires -Version 7.0
$ErrorActionPreference = 'Stop'
$subscription = '11111111-1111-1111-1111-111111111111'
$deployer = '22222222-2222-2222-2222-222222222222'
$runtime = '33333333-3333-3333-3333-333333333333'
$stranger = '44444444-4444-4444-4444-444444444444'
. "$PSScriptRoot/../scripts/Set-GalleryDelegation.ps1" -Environment development -SubscriptionId $subscription -ResourceGroup gallery -DeploymentPrincipalId $deployer

$tableContributor = '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'
$blobOwner = 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
$blobContributor = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
$blobDelegator = 'db58b8e5-c6ad-4a2a-8342-4190687cbf4a'
$groupId = "/subscriptions/$subscription/resourceGroups/gallery"
$dataId = "$groupId/providers/Microsoft.Storage/storageAccounts/gallebdataabcdefghijklm"
$hostId = "$groupId/providers/Microsoft.Storage/storageAccounts/gallebhostabcdefghijklm"
$identityId = "$groupId/providers/Microsoft.ManagedIdentity/userAssignedIdentities/gallery-development"
# The conditions configured in production before and after the incident in #51.
$twoRoles = "(!(ActionMatches{'Microsoft.Authorization/roleAssignments/delete'})) AND (!(ActionMatches{'Microsoft.Authorization/roleAssignments/write'}) OR ( @Request[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {$blobOwner, $tableContributor} AND @Request[Microsoft.Authorization/roleAssignments:PrincipalType] ForAnyOfAnyValues:StringEqualsIgnoreCase {'ServicePrincipal'}))"
function Get-BlobCondition([string] $Principal) {
    "(!(ActionMatches{'Microsoft.Authorization/roleAssignments/delete'})) AND (!(ActionMatches{'Microsoft.Authorization/roleAssignments/write'}) OR (@Request[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {$blobContributor, $blobDelegator} AND @Request[Microsoft.Authorization/roleAssignments:PrincipalType] ForAnyOfAnyValues:StringEqualsIgnoreCase {'ServicePrincipal'} AND @Request[Microsoft.Authorization/roleAssignments:PrincipalId] ForAnyOfAnyValues:GuidEquals {$Principal}))"
}

function Assert-True {
    param([bool] $Condition, [string] $Message)
    if (-not $Condition) { throw $Message }
}
function Assert-Fails {
    param([scriptblock] $Action, [string] $Message)
    try { & $Action 6>$null | Out-Null } catch {
        if ($_.Exception.Message -notlike "*$Message*") { throw }
        return
    }
    throw "Expected failure containing: $Message"
}
function New-Assignment([string] $Scope, [string] $Condition) {
    @{
        id = "$Scope/providers/Microsoft.Authorization/roleAssignments/$(New-Guid)"
        properties = @{
            scope = $Scope; principalId = $deployer; condition = $Condition
            roleDefinitionId = "/subscriptions/$subscription/providers/Microsoft.Authorization/roleDefinitions/f58310d9-a9f6-439a-9e8d-f62e7b41a168"
        }
    }
}
function Reset-Fixture([object[]] $Assignments = @(), [bool] $Exists = $true) {
    $script:assignments = @($Assignments)
    $script:exists = $Exists
    $script:writes = @()
}
function Invoke-AzureCliJson {
    param([string[]] $Arguments)
    if ($Arguments[2] -eq 'create') { $script:writes += 'foundation'; $script:exists = $true; return @{} }
    Assert-True ($Arguments[2] -eq 'what-if') "Unexpected CLI call: $Arguments"
    $type = if ($script:exists) { 'Deploy' } else { 'Create' }
    return @{ changes = @(
            @{ resourceId = $identityId; changeType = $type }, @{ resourceId = $dataId; changeType = $type }, @{ resourceId = $hostId; changeType = $type }
            @{ resourceId = $dataId.Replace('abc', 'xyz'); changeType = 'Ignore' }
        ) }
}
function Invoke-AzureResourceManager {
    param([string] $Method, [string] $Path, [hashtable] $Body)
    $resource = $Path.Split('?')[0]
    if ($Method -eq 'PUT') {
        $script:writes += $resource
        $scope = $resource -replace '/providers/Microsoft.Authorization/.*$'
        $others = @($script:assignments | Where-Object id -ne $resource)
        # Azure rejects a second assignment of the same role and principal at one scope.
        Assert-True (-not ($others | Where-Object { $_.properties.scope -eq $scope })) 'RoleAssignmentExists'
        $script:assignments = $others + @{ id = $resource; properties = $Body.properties + @{ scope = $scope } }
        return
    }
    Assert-True ($Method -eq 'GET') "Unexpected $Method"
    if ($resource -eq $identityId) { return @{ properties = @{ principalId = $runtime } } }
    $scope = $resource -replace '/providers/Microsoft.Authorization/.*$'
    return @{ value = @($script:assignments | Where-Object { "$scope/".StartsWith("$($_.properties.scope)/") }) }
}
function Test-Allowed([string] $Scope, [string] $Role, [string] $Principal) {
    $condition = ($script:assignments | Where-Object { $_.properties.scope -eq $Scope }).properties.condition
    return (Test-DelegationCondition $condition $Role $Principal) -eq $true
}

# Old two-role configuration.
$group = New-Assignment $groupId $twoRoles
Reset-Fixture @($group)
Assert-Fails { Invoke-GalleryDelegation } 'Missing exact account delegation for 5 role assignment(s)'
Assert-Fails { Invoke-GalleryDelegation } "-Environment development -SubscriptionId $subscription -ResourceGroup 'gallery' -DeploymentPrincipalId $deployer -Apply"
Invoke-GalleryDelegation -Apply -WhatIf 6>$null
Assert-True ($script:writes.Count -eq 0) 'Checks and -WhatIf must not write'
Invoke-GalleryDelegation -Apply 6>$null
Assert-True ($script:writes.Count -eq 2 -and $script:assignments.Count -eq 3) 'Expected both account delegations'
Assert-True ($script:assignments[0].id -eq $group.id -and $script:assignments[0].properties.condition -ceq $twoRoles) 'Group delegation changed'
foreach ($role in $blobContributor, $blobDelegator) {
    Assert-True (Test-Allowed $dataId $role $runtime) 'Runtime Blob role missing'
    Assert-True (-not (Test-Allowed $dataId $role $deployer)) 'CI could grant itself photo access'
    Assert-True (-not (Test-Allowed $dataId $role $stranger)) 'Another environment identity is allowed'
}
foreach ($account in $dataId, $hostId) {
    foreach ($role in $blobOwner, $blobContributor, $blobDelegator, $tableContributor) {
        Assert-True (-not (Test-Allowed $account $role $stranger)) 'Unrelated principal allowed'
        Assert-True ((Test-Allowed $account $role $deployer) -eq ($account -eq $dataId -and $role -eq $tableContributor)) 'Unexpected deployer permissions'
        $expectedAccount = if ($role -eq $blobOwner) { $hostId } else { $dataId }
        Assert-True ((Test-Allowed $account $role $runtime) -eq ($account -eq $expectedAccount)) 'Wrong runtime account'
    }
}
Assert-True ($script:assignments[1].properties.condition.StartsWith("(!(ActionMatches{'Microsoft.Authorization/roleAssignments/delete'})) AND ")) 'Deletes must be denied'
Invoke-GalleryDelegation -Apply 6>$null
Invoke-GalleryDelegation 6>$null
Assert-True ($script:writes.Count -eq 2) 'Second run must not write'

# Migrate both operator and script variants, then simulate operator removal of the group grant.
$blobOnly = Get-BlobCondition $runtime
foreach ($old in $blobOnly, ($blobOnly.Replace(' OR (', ' OR ((') + ')')) {
    $previous = New-Assignment $dataId $old
    Reset-Fixture @($group, $previous)
    Assert-Fails { Invoke-GalleryDelegation } 'Missing exact account delegation'
    Invoke-GalleryDelegation -Apply 6>$null
    Assert-True ($script:writes.Count -eq 2 -and $previous.id -in $script:writes) 'Expected in-place migration and host delegation'
    Invoke-GalleryDelegation 6>$null
    $script:assignments = @($script:assignments | Where-Object id -ne $group.id)
    Invoke-GalleryDelegation 6>$null
    Invoke-GalleryDelegation -Apply 6>$null
    Assert-True ($script:writes.Count -eq 2) 'Migration must not depend on inherited grants'
}

# Fresh environment without resources or delegation.
Reset-Fixture @() $false
Assert-Fails { Invoke-GalleryDelegation } 'Missing exact account delegation for 5 role assignment(s)'
Invoke-GalleryDelegation -Apply -WhatIf 6>$null
Assert-True ($script:writes.Count -eq 0) 'Fresh -WhatIf must not write'
Invoke-GalleryDelegation -Apply 6>$null
Assert-True ($script:writes[0] -eq 'foundation' -and $script:writes.Count -eq 3) 'Expected prerequisites and one delegation per account'
Assert-True ((Test-Allowed $hostId $blobOwner $runtime) -and -not (Test-Allowed $dataId $blobOwner $runtime)) 'Host permissions reached gallery media'
Assert-True ((Test-Allowed $dataId $tableContributor $deployer) -and -not (Test-Allowed $dataId $blobContributor $deployer)) 'Deployer needs table access only'
Invoke-GalleryDelegation -Apply 6>$null
Assert-True ($script:writes.Count -eq 3) 'Second fresh run must not write'

# Never carry stale or broader rights into an account policy.
foreach ($unsafe in (Get-BlobCondition $stranger), '', $twoRoles, "($blobOnly) OR ($twoRoles)") {
    Reset-Fixture @($group, (New-Assignment $dataId $unsafe))
    Assert-Fails { Invoke-GalleryDelegation } 'Missing exact account delegation'
    Assert-Fails { Invoke-GalleryDelegation -Apply } 'left unchanged'
    Assert-True ($script:writes.Count -eq 0) 'Unsafe delegation rewritten'
}

# Unknown conditions never count as permission; unreadable ones are never rewritten.
$request = '@Request[Microsoft.Authorization/roleAssignments:RoleDefinitionId]'
Assert-True (Test-DelegationCondition "((!(ActionMatches{'Microsoft.Authorization/roleAssignments/write'})) OR ($request ForAnyOfAnyValues:GuidEquals{$blobOwner})) AND ((!(ActionMatches{'Microsoft.Authorization/roleAssignments/delete'})) OR (@Resource[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals{$blobOwner}))" $blobOwner $runtime) 'Portal condition not understood'
foreach ($condition in "$request ForAnyOfAllValues:GuidNotEquals {$blobOwner}", "!($request ForAnyOfAllValues:GuidNotEquals {$blobOwner})") {
    Assert-True ($null -eq (Test-DelegationCondition $condition $blobDelegator $runtime)) 'Unsupported operator treated as known'
}
Reset-Fixture @((New-Assignment $groupId $twoRoles), (New-Assignment $dataId 'not a condition'))
Assert-Fails { Invoke-GalleryDelegation -Apply 3>$null } 'left unchanged'
Assert-True ($script:writes.Count -eq 0) 'Unreadable delegation was modified'

# The shared deployer must not mix the two runtime identities.
& {
    $Environment = 'production'
    $identityId = $identityId.Replace('development', 'production')
    $developmentRuntime = $runtime
    $runtime = $stranger
    Reset-Fixture @($group, (New-Assignment $dataId (Get-BlobCondition $runtime)))
    Invoke-GalleryDelegation -Apply 6>$null
    Invoke-GalleryDelegation 6>$null
    Assert-True (-not (Test-Allowed $hostId $blobOwner $developmentRuntime)) 'Development runtime allowed on production host'
    Assert-True (-not (Test-Allowed $dataId $tableContributor $developmentRuntime)) 'Development runtime allowed on production data'
}

# The prerequisites must match the template, and unreadable assignments must not be skipped.
$bicep = (Get-Content -Raw "$PSScriptRoot/../infra/gallery.bicep").ReplaceLineEndings("`n")
$foundation = Get-Content -Raw "$PSScriptRoot/../infra/gallery-foundation.json" | ConvertFrom-Json -AsHashtable
Assert-True ($bicep.Contains('var suffix = uniqueString(resourceGroup().id, mode)') -and
    $foundation.variables.suffix -eq "[uniqueString(resourceGroup().id, parameters('mode'))]") 'Resource names differ from gallery.bicep'
$properties = [regex]::Match($bicep, '(?s)var storageProperties = \{\n(.*?)\n\}').Groups[1].Value.Split("`n") | ForEach-Object {
    $key, $value = $_.Trim().Split(': '); "$key=$($value.Trim("'"))"
}
$expected = $foundation.variables.storageProperties.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }
Assert-True (-not (Compare-Object $properties $expected)) 'Storage security settings differ from gallery.bicep'
foreach ($change in @('scope: photos', 'scope: other'), @("resource mediaAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {", "resource mediaAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (policyApproved) {")) {
    Assert-True ($bicep.Contains($change[0])) 'Fixture no longer matches gallery.bicep'
    Assert-Fails { Get-RequiredAccess $bicep.Replace($change[0], $change[1]) development } 'Update Get-RequiredAccess'
}
