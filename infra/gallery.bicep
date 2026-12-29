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
param clerkWebhookSigningSecret string = ''
param policyApproved bool = false
param allowNative bool = false
param photoSearch bool = false
@secure()
param globalAdminEmail string = ''

var suffix = uniqueString(resourceGroup().id, mode)
var tableName = mode == 'production' ? 'Mpga2Production' : 'Mpga2Development'
// Photo search needs the larger size when search and HEIC uploads meet on one server.
var instanceMemory = mode == 'production' ? 4096 : 2048
var tableContributor = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3')
var blobOwner = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b')
var blobContributor = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')
var blobDelegator = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'db58b8e5-c6ad-4a2a-8342-4190687cbf4a')

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'gallery-${mode}'
  location: location
}

// Host package/lock permissions must never extend to gallery media.
var storageProperties = {
  allowBlobPublicAccess: false
  allowSharedKeyAccess: false
  supportsHttpsTrafficOnly: true
  minimumTlsVersion: 'TLS1_2'
}

resource dataAccount 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'gallebdata${suffix}'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: storageProperties
}

resource hostAccount 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'gallebhost${suffix}'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: storageProperties
}

resource gallery 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' = {
  name: '${dataAccount.name}/default/${tableName}'
  properties: {}
}

// Lets the website read originals through their signed links to put them into a ZIP file. It opens
// nothing: without a signed link every request is still refused.
resource photoService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: dataAccount
  name: 'default'
  properties: {
    cors: {
      corsRules: [
        {
          allowedOrigins: origins
          allowedMethods: ['GET', 'HEAD']
          allowedHeaders: []
          exposedHeaders: []
          maxAgeInSeconds: 3600
        }
      ]
    }
  }
}

resource photos 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  name: '${dataAccount.name}/default/photos'
  properties: { publicAccess: 'None' }
  dependsOn: [photoService]
}

resource mediaAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: photos
  name: guid(photos.id, identity.id, blobContributor)
  properties: {
    principalType: 'ServicePrincipal'
    principalId: identity.properties.principalId
    roleDefinitionId: blobContributor
  }
}

resource delegationAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: dataAccount
  name: guid(dataAccount.id, identity.id, blobDelegator)
  properties: {
    principalType: 'ServicePrincipal'
    principalId: identity.properties.principalId
    roleDefinitionId: blobDelegator
  }
}

resource packages 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  name: '${hostAccount.name}/default/packages'
  properties: { publicAccess: 'None' }
}

resource hostAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: hostAccount
  name: guid(hostAccount.id, identity.id, blobOwner)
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
      scaleAndConcurrency: {
        maximumInstanceCount: 40
        instanceMemoryMB: instanceMemory
        triggers: { http: { perInstanceConcurrency: 3 } }
      }
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${hostAccount.properties.primaryEndpoints.blob}packages'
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
        { name: 'AzureWebJobsStorage__accountName', value: hostAccount.name }
        { name: 'AzureWebJobsStorage__credential', value: 'managedidentity' }
        { name: 'AzureWebJobsStorage__clientId', value: identity.properties.clientId }
        { name: 'GALLERY_IDENTITY_CLIENT_ID', value: identity.properties.clientId }
        { name: 'GALLERY_ENVIRONMENT', value: mode }
        { name: 'GALLERY_STORAGE_ACCOUNT', value: dataAccount.name }
        { name: 'GALLERY_STORAGE_REGION', value: location }
        { name: 'GALLERY_POLICY_APPROVED', value: policyApproved ? 'true' : 'false' }
        { name: 'CLERK_SECRET_KEY', value: clerkSecret }
        { name: 'CLERK_WEBHOOK_SIGNING_SECRET', value: clerkWebhookSigningSecret }
        { name: 'CLERK_ISSUER', value: clerkIssuer }
        { name: 'CLERK_AUTHORIZED_PARTIES', value: join(origins, ',') }
        { name: 'CLERK_ALLOW_NATIVE', value: allowNative ? 'true' : 'false' }
        { name: 'GALLERY_PHOTO_SEARCH', value: photoSearch ? 'true' : 'false' }
        { name: 'GALLERY_GLOBAL_ADMIN_EMAIL', value: globalAdminEmail }
      ]
    }
  }
  dependsOn: [packages, hostAccess, apiAccess, mediaAccess, delegationAccess]
}

output storageAccount string = dataAccount.name
output apiOrigin string = 'https://${api.properties.defaultHostName}'
