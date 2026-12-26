@allowed(['development', 'production'])
param mode string
param location string = resourceGroup().location
param appName string
param deploymentPrincipalId string
param origins array
param clerkIssuer string
@secure()
param clerkSecret string
@secure()
param clerkJwtKey string
param policyApproved bool = false

var suffix = uniqueString(resourceGroup().id, mode)
var tableName = mode == 'production' ? 'Mpga2Production' : 'Mpga2Development'
var tableContributor = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3')
var blobOwner = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b')

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'gallery-${mode}'
  location: location
}

// Host package/lock permissions must never extend to gallery media.
resource accounts 'Microsoft.Storage/storageAccounts@2023-05-01' = [for prefix in ['gallebdata', 'gallebhost']: {
  name: '${prefix}${suffix}'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    supportsHttpsTrafficOnly: true
    minimumTlsVersion: 'TLS1_2'
  }
}]

resource gallery 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' = {
  name: '${accounts[0].name}/default/${tableName}'
  properties: {}
  dependsOn: [accounts[0]]
}

resource packages 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  name: '${accounts[1].name}/default/packages'
  properties: { publicAccess: 'None' }
  dependsOn: [accounts[1]]
}

resource hostAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: accounts[1]
  name: guid(accounts[1].id, identity.id, blobOwner)
  properties: {
    principalType: 'ServicePrincipal'
    principalId: identity.properties.principalId
    roleDefinitionId: blobOwner
  }
}

resource apiAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: gallery
  name: guid(gallery.id, identity.id, tableContributor)
  properties: {
    principalType: 'ServicePrincipal'
    principalId: identity.properties.principalId
    roleDefinitionId: tableContributor
  }
}

resource seedAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: gallery
  name: guid(gallery.id, deploymentPrincipalId, tableContributor)
  properties: {
    principalType: 'ServicePrincipal'
    principalId: deploymentPrincipalId
    roleDefinitionId: tableContributor
  }
}

resource plan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: '${appName}-plan'
  location: location
  kind: 'functionapp'
  sku: { name: 'FC1', tier: 'FlexConsumption' }
  properties: { reserved: true }
}

resource api 'Microsoft.Web/sites@2024-04-01' = {
  name: appName
  location: location
  kind: 'functionapp,linux'
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    functionAppConfig: {
      runtime: { name: 'node', version: '22' }
      scaleAndConcurrency: { maximumInstanceCount: 40, instanceMemoryMB: 2048 }
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${accounts[1].properties.primaryEndpoints.blob}packages'
          authentication: {
            type: 'UserAssignedIdentity'
            userAssignedIdentityResourceId: identity.id
          }
        }
      }
    }
    siteConfig: {
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      cors: { allowedOrigins: origins, supportCredentials: false }
      appSettings: [
        { name: 'AzureWebJobsStorage__accountName', value: accounts[1].name }
        { name: 'AzureWebJobsStorage__credential', value: 'managedidentity' }
        { name: 'AzureWebJobsStorage__clientId', value: identity.properties.clientId }
        { name: 'GALLERY_IDENTITY_CLIENT_ID', value: identity.properties.clientId }
        { name: 'GALLERY_ENVIRONMENT', value: mode }
        { name: 'GALLERY_STORAGE_ACCOUNT', value: accounts[0].name }
        { name: 'GALLERY_POLICY_APPROVED', value: string(policyApproved) }
        { name: 'CLERK_SECRET_KEY', value: clerkSecret }
        { name: 'CLERK_JWT_KEY', value: clerkJwtKey }
        { name: 'CLERK_ISSUER', value: clerkIssuer }
        { name: 'CLERK_AUTHORIZED_PARTIES', value: join(origins, ',') }
      ]
    }
  }
  dependsOn: [packages, hostAccess, apiAccess]
}

output storageAccount string = accounts[0].name
output apiOrigin string = 'https://${api.properties.defaultHostName}'
