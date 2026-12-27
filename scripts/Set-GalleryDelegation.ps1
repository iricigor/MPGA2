#Requires -Version 7.0
<#
.SYNOPSIS
Checks, and with -Apply repairs, the RBAC delegation that lets the deployment identity create the role
assignments declared in infra/gallery.bicep.
.DESCRIPTION
Without -Apply this is read-only and fails if anything is missing; the Gallery API workflow runs it this way.
-Apply is for a privileged operator. It creates missing prerequisites and adds only missing delegations,
limited to this environment's storage accounts and exact role/principal pairs. It never deletes assignments.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][ValidateSet('development', 'production')][string] $Environment,
    [Parameter(Mandatory)][guid] $SubscriptionId,
    [Parameter(Mandatory)][ValidatePattern('^[\w.()-]+$')][string] $ResourceGroup,
    [Parameter(Mandatory)][guid] $DeploymentPrincipalId,
    [switch] $Apply
)

$ErrorActionPreference = 'Stop'
$galleryTemplate = Join-Path $PSScriptRoot '../infra/gallery.bicep'
$foundationTemplate = Join-Path $PSScriptRoot '../infra/gallery-foundation.json'
$rbacAdministrator = 'f58310d9-a9f6-439a-9e8d-f62e7b41a168'
# Built-in roles that may write role assignments: RBAC Administrator, User Access Administrator, Owner.
$delegatingRoles = @($rbacAdministrator, '18d7d88d-d35e-4fb5-a5c3-7773c20a72d9', '8e3af657-a8ff-443c-a75c-2fe8c4bcb635')
$writeAction = 'Microsoft.Authorization/roleAssignments/write'
$deleteAction = 'Microsoft.Authorization/roleAssignments/delete'

function Invoke-AzureCliJson {
    param([string[]] $Arguments)
    $output = & az @Arguments --only-show-errors --output json
    if ($LASTEXITCODE -ne 0) { throw "Azure CLI failed (exit $LASTEXITCODE): az $($Arguments[0..2] -join ' ')." }
    return ($output -join "`n" | ConvertFrom-Json -AsHashtable)
}

function Invoke-AzureResourceManager {
    param([string] $Method, [string] $Path, [hashtable] $Body)
    if (-not $script:armToken) {
        $script:armToken = (Invoke-AzureCliJson @('account', 'get-access-token', '--subscription', "$SubscriptionId",
                '--resource', 'https://management.azure.com/')).accessToken
    }
    $request = @{
        Method = $Method
        Uri = "https://management.azure.com$Path"
        Headers = @{ Authorization = "Bearer $script:armToken" }
        Verbose = $false
        Debug = $false
    }
    if ($Body) {
        $request.ContentType = 'application/json'
        $request.Body = ConvertTo-Json -InputObject $Body -Depth 10 -Compress
    }
    try { return (Invoke-RestMethod @request | ConvertTo-Json -Depth 20 | ConvertFrom-Json -AsHashtable) }
    catch {
        $code = try { ($_.ErrorDetails.Message | ConvertFrom-Json).error.code } catch { 'no error code' }
        throw "Azure Resource Manager $Method failed (HTTP $([int] $_.Exception.Response.StatusCode), $code) for $($Path.Split('?')[0])."
    }
}

# The template stays the only list of required roles. Unknown syntax fails instead of skipping an assignment.
function Get-RequiredAccess {
    param([string] $Template, [string] $Mode)
    $table = [regex]::Match($Template, "(?m)^var tableName = mode == 'production' \? '(\w+)' : '(\w+)'\s*$")
    if (-not $table.Success) { throw 'Cannot read tableName from gallery.bicep. Update Get-RequiredAccess.' }
    $tableName = $table.Groups[$(if ($Mode -eq 'production') { 1 } else { 2 })].Value

    $resources = @{}
    foreach ($match in [regex]::Matches($Template, "(?ms)^resource (\w+) '([^'@]+)@[^']+' = \{\r?\n(.*?)^\}")) {
        $resources[$match.Groups[1].Value] = @{ Type = $match.Groups[2].Value; Body = $match.Groups[3].Value }
    }
    function Get-Field([string] $Symbol, [string] $Name) {
        $field = [regex]::Match([string] $resources[$Symbol].Body, "(?m)^ +${Name}: *(.+?)\s*$")
        if (-not $field.Success) { throw "Cannot read $Name of '$Symbol' in gallery.bicep. Update Get-RequiredAccess." }
        return $field.Groups[1].Value
    }

    $assignments = @($resources.Keys | Where-Object { $resources[$_].Type -eq 'Microsoft.Authorization/roleAssignments' } | Sort-Object)
    $declared = [regex]::Matches($Template, "'Microsoft\.Authorization/roleAssignments@").Count
    if (-not $declared -or $assignments.Count -ne $declared) {
        throw "Read $($assignments.Count) of $declared role assignments in gallery.bicep. Update Get-RequiredAccess."
    }
    foreach ($symbol in $assignments) {
        $scope = Get-Field $symbol 'scope'
        $path = ''
        $name = Get-Field $scope 'name'
        if ($name -match '^''\$\{(\w+)\.name\}/(.+)''$') {
            $types = $resources[$scope].Type.Split('/') | Select-Object -Skip 2
            $names = $Matches[2].Replace('${tableName}', $tableName).Split('/')
            $scope = $Matches[1]
            $path = (0..($names.Count - 1) | ForEach-Object { "/$(@($types)[$_])/$($names[$_])" }) -join ''
            $name = Get-Field $scope 'name'
        }
        if ($path.Contains('$') -or $name -notmatch '^''(\w+)\$\{suffix\}''$' -or
            $resources[$scope].Type -ne 'Microsoft.Storage/storageAccounts') {
            throw "Unsupported scope for '$symbol' in gallery.bicep. Update Get-RequiredAccess."
        }
        $accountPrefix = $Matches[1]
        $role = Get-Field $symbol 'roleDefinitionId'
        $roleId = [regex]::Match($Template, "(?m)^var $([regex]::Escape($role)) = subscriptionResourceId\('Microsoft\.Authorization/roleDefinitions', '([0-9a-f-]{36})'\)")
        $principal = switch (Get-Field $symbol 'principalId') {
            'identity.properties.principalId' { 'runtime' }
            'deploymentPrincipalId' { 'deployer' }
        }
        if (-not $roleId.Success -or -not $principal -or (Get-Field $symbol 'principalType') -ne "'ServicePrincipal'") {
            throw "Unsupported role or principal for '$symbol' in gallery.bicep. Update Get-RequiredAccess."
        }
        [pscustomobject]@{
            Role = $role; RoleId = $roleId.Groups[1].Value; Principal = $principal; Account = $accountPrefix; Path = $path
        }
    }
}

# Evaluates an ABAC condition for creating one role assignment. Returns $null when the result is unknown,
# so unsupported attributes or operators never count as permission.
function Test-DelegationCondition {
    param([string] $Condition, [string] $RoleId, [string] $PrincipalId)
    $pattern = '\G\s*(?:(?<op>\(|\)|!|&&|\|\||\b(?:AND|OR|NOT)\b)|ActionMatches\s*\{\s*''(?<action>[^'']*)''\s*\}|@(?<attribute>\w+\[[^\]]+\])\s*(?<operator>[\w:]+)\s*(?<values>\{[^}]*\}|''[^'']*''|[\w-]+))'
    $tokens = [regex]::Matches($Condition, $pattern, 'IgnoreCase')
    if (($tokens | Measure-Object Length -Sum).Sum -ne $Condition.TrimEnd().Length) { throw 'Unsupported delegation condition.' }
    $state = @{ Index = 0 }

    function Test-Operator([string[]] $Names) {
        if ($state.Index -lt $tokens.Count -and $tokens[$state.Index].Groups['op'].Value -in $Names) { $state.Index++; return $true }
        return $false
    }
    function Read-Or {
        $values = @(, (Read-And))
        while (Test-Operator 'OR', '||') { $values += , (Read-And) }
        if ($values -contains $true) { return $true }
        if ($values -contains $null) { return $null }
        return $false
    }
    function Read-And {
        $values = @(, (Read-Term))
        while (Test-Operator 'AND', '&&') { $values += , (Read-Term) }
        if ($values -contains $false) { return $false }
        if ($values -contains $null) { return $null }
        return $true
    }
    function Read-Term {
        if (Test-Operator '!', 'NOT') {
            $value = Read-Term
            if ($null -eq $value) { return $null }
            return -not $value
        }
        if (Test-Operator '(') {
            $value = Read-Or
            if (-not (Test-Operator ')')) { throw 'Unsupported delegation condition.' }
            return $value
        }
        if ($state.Index -ge $tokens.Count -or $tokens[$state.Index].Groups['op'].Success) { throw 'Unsupported delegation condition.' }
        $groups = $tokens[$state.Index++].Groups
        if ($groups['action'].Success) { return $writeAction -like $groups['action'].Value }
        if ($groups['operator'].Value -notin 'ForAnyOfAnyValues:GuidEquals', 'ForAnyOfAnyValues:StringEqualsIgnoreCase') { return $null }
        $actual = switch ($groups['attribute'].Value) {
            'Request[Microsoft.Authorization/roleAssignments:RoleDefinitionId]' { $RoleId }
            'Request[Microsoft.Authorization/roleAssignments:PrincipalType]' { 'ServicePrincipal' }
            'Request[Microsoft.Authorization/roleAssignments:PrincipalId]' { $PrincipalId }
        }
        if (-not $actual) { return $null }
        return $actual -in @($groups['values'].Value.Trim('{', '}').Split(',').Trim().Trim("'"))
    }

    $result = Read-Or
    if ($state.Index -ne $tokens.Count) { throw 'Unsupported delegation condition.' }
    return $result
}

function Test-Delegated {
    param([object[]] $Delegations, [object] $Requirement)
    foreach ($delegation in $Delegations) {
        $scope = $delegation.properties.scope.TrimEnd('/')
        if ($Requirement.Scope -ne $scope -and -not $Requirement.Scope.StartsWith("$scope/", 'OrdinalIgnoreCase')) { continue }
        if (-not $delegation.properties.condition) { return $true }
        try {
            if (Test-DelegationCondition $delegation.properties.condition $Requirement.RoleId $Requirement.PrincipalId) { return $true }
        }
        catch { Write-Warning "Cannot evaluate the condition of $($delegation.id); it is not counted as permission." }
    }
    return $false
}

# Includes inherited, child-scope and group-based assignments.
function Get-Delegation {
    param([string] $Scope)
    $path = "$Scope/providers/Microsoft.Authorization/roleAssignments?api-version=2022-04-01&`$filter=assignedTo('$DeploymentPrincipalId')"
    while ($path) {
        $page = Invoke-AzureResourceManager GET $path
        foreach ($item in $page.value) {
            if ($item.properties.roleDefinitionId.Split('/')[-1] -in $delegatingRoles) { $item }
        }
        $path = if ($page['nextLink']) { ([uri] $page.nextLink).PathAndQuery }
    }
}

# Each principal has its own clause, so the deployer can never be given a runtime identity's Blob role.
function New-DelegationCondition {
    param([object[]] $Requirements)
    $attribute = '@Request[Microsoft.Authorization/roleAssignments'
    $clauses = $Requirements | Group-Object PrincipalId | ForEach-Object {
        $roles = ($_.Group.RoleId | Sort-Object -Unique) -join ', '
        "($attribute`:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {$roles} AND $attribute`:PrincipalType] ForAnyOfAnyValues:StringEqualsIgnoreCase {'ServicePrincipal'} AND $attribute`:PrincipalId] ForAnyOfAnyValues:GuidEquals {$($_.Name)})"
    }
    return "(!(ActionMatches{'$deleteAction'})) AND (!(ActionMatches{'$writeAction'}) OR ($($clauses -join ' OR ')))"
}

# What-if resolves the template's generated names and existence without changing anything.
function Get-Foundation {
    $result = Invoke-AzureCliJson @('deployment', 'group', 'what-if', '--subscription', "$SubscriptionId",
        '--resource-group', $ResourceGroup, '--template-file', $foundationTemplate, '--parameters', "mode=$Environment",
        '--result-format', 'ResourceIdOnly', '--no-pretty-print')
    $resources = @($result.changes | Where-Object changeType -ne 'Ignore')
    if ($resources.Count -ne 3 -or @($resources | Where-Object changeType -notin 'Create', 'Deploy')) {
        throw 'Azure returned an unexpected plan for infra/gallery-foundation.json.'
    }
    foreach ($resource in $resources) {
        [pscustomobject]@{ Id = $resource.resourceId; Name = $resource.resourceId.Split('/')[-1]; Exists = $resource.changeType -eq 'Deploy' }
    }
}

function Invoke-GalleryDelegation {
    [CmdletBinding(SupportsShouldProcess)]
    param([switch] $Apply)
    $required = @(Get-RequiredAccess (Get-Content -Raw $galleryTemplate) $Environment)
    $foundation = @(Get-Foundation)
    $absent = @($foundation | Where-Object { -not $_.Exists })
    if ($absent -and $Apply) {
        if (-not $PSCmdlet.ShouldProcess($absent.Name -join ', ', 'Create gallery identity and storage accounts')) {
            Write-Host 'Delegations depend on the identity above and are planned after it exists.'
            return
        }
        Invoke-AzureCliJson @('deployment', 'group', 'create', '--subscription', "$SubscriptionId", '--resource-group', $ResourceGroup,
            '--name', "gallery-foundation-$Environment", '--template-file', $foundationTemplate, '--parameters', "mode=$Environment") | Out-Null
        $foundation = @(Get-Foundation)
        $absent = @($foundation | Where-Object { -not $_.Exists })
        if ($absent) { throw "Azure did not create: $($absent.Name -join ', ')." }
    }

    $identity = $foundation | Where-Object Name -eq "gallery-$Environment"
    $runtimeId = if ($identity.Exists) { (Invoke-AzureResourceManager GET "$($identity.Id)?api-version=2023-01-31").properties.principalId }
    if ($runtimeId -eq "$DeploymentPrincipalId") { throw 'The deployment and runtime identities must differ.' }

    $missing = @()
    foreach ($group in $required | Group-Object Account) {
        $account = @($foundation | Where-Object { $_.Name.StartsWith($group.Name) })
        if ($account.Count -ne 1) { throw "infra/gallery-foundation.json does not define $($group.Name)." }
        $accountId = $account[0].Id
        # Before the account exists, only assignments on the resource group or above can apply.
        $delegations = @(Get-Delegation $(if ($account[0].Exists) { $accountId } else { $accountId -replace '/providers/.*$' }))
        $requirements = foreach ($item in $group.Group) {
            [pscustomobject]@{
                Role = $item.Role; RoleId = $item.RoleId; Principal = $item.Principal; Scope = "$accountId$($item.Path)"
                PrincipalId = if ($item.Principal -eq 'deployer') { "$DeploymentPrincipalId" } else { $runtimeId }
            }
        }
        $uncovered = @($requirements | Where-Object { -not (Test-Delegated $delegations $_) })
        foreach ($item in $requirements) {
            Write-Host "$(if ($item -in $uncovered) { 'MISSING' } else { 'OK     ' }) $($item.Role) ($($item.RoleId)) for $($item.Principal) $($item.PrincipalId) on $($item.Scope)"
        }
        if (-not $uncovered) { continue }
        if (-not $Apply) { $missing += $uncovered; continue }

        # Azure allows one assignment per role, principal and scope, so extend an existing one without narrowing it.
        $existing = $delegations | Where-Object {
            $_.properties.scope -eq $accountId -and $_.properties.principalId -eq "$DeploymentPrincipalId" -and
            $_.properties.roleDefinitionId.Split('/')[-1] -eq $rbacAdministrator
        } | Select-Object -First 1
        $condition = New-DelegationCondition $uncovered
        $properties = @{
            roleDefinitionId = "/subscriptions/$SubscriptionId/providers/Microsoft.Authorization/roleDefinitions/$rbacAdministrator"
            principalId = "$DeploymentPrincipalId"
            principalType = 'ServicePrincipal'
            description = "Gallery $Environment deployment: only the roles declared in infra/gallery.bicep."
            conditionVersion = '2.0'
        }
        $id = "$accountId/providers/Microsoft.Authorization/roleAssignments/$(New-Guid)"
        if ($existing) {
            $id = $existing.id
            try { Test-DelegationCondition $existing.properties.condition $uncovered[0].RoleId $uncovered[0].PrincipalId | Out-Null }
            catch { throw "Review $id manually: its condition is not supported, so it was left unchanged." }
            $condition = "($($existing.properties.condition)) OR ($condition)"
            if ($existing.properties['description']) { $properties.description = $existing.properties.description }
        }
        $properties.condition = $condition
        if (@($uncovered | Where-Object { -not (Test-DelegationCondition $condition $_.RoleId $_.PrincipalId) })) {
            throw 'The planned delegation does not cover the template.'
        }
        Write-Host "Condition: $condition"
        if ($PSCmdlet.ShouldProcess($id, "$(if ($existing) { 'Extend' } else { 'Create' }) conditional RBAC delegation")) {
            Invoke-AzureResourceManager PUT "$id`?api-version=2022-04-01" @{ properties = $properties } | Out-Null
            Write-Host 'Saved. Azure can take up to 10 minutes to apply role changes.'
        }
    }

    if ($absent) { Write-Host "Not created yet: $($absent.Name -join ', ')" }

    if ($missing) {
        throw "The deployment identity cannot create $($missing.Count) role assignment(s) declared in infra/gallery.bicep. An operator allowed to manage role assignments must run: pwsh scripts/Set-GalleryDelegation.ps1 -Environment $Environment -SubscriptionId $SubscriptionId -ResourceGroup '$ResourceGroup' -DeploymentPrincipalId $DeploymentPrincipalId -Apply"
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    try { Invoke-GalleryDelegation -Apply:$Apply }
    catch {
        if ($env:GITHUB_ACTIONS) { Write-Host "::error title=Gallery RBAC delegation::$($_.Exception.Message)" }
        else { Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red }
        exit 1
    }
}
