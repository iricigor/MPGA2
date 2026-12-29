// What photo search needs besides infra/gallery.bicep: a queue, a container for the model files and access to the
// queue. An operator deploys it once per environment, before the setting is turned on. It is separate, so that the
// regular deployment needs no further rights and an environment without photo search gets none of this.
@allowed(['development', 'production'])
param mode string

var suffix = uniqueString(resourceGroup().id, mode)
var queueContributor = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '974c5e8b-45b9-4653-ba55-5f855dd0fb88')

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: 'gallery-${mode}'
}

resource hostAccount 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: 'gallebhost${suffix}'
}

resource models 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  name: '${hostAccount.name}/default/models'
  properties: { publicAccess: 'None' }
}

resource queue 'Microsoft.Storage/storageAccounts/queueServices/queues@2023-05-01' = {
  name: '${hostAccount.name}/default/photo-search'
}

// This account holds nothing but the Functions host's own data, and the trigger also needs the poison queue.
resource queueAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: hostAccount
  name: guid(hostAccount.id, identity.id, queueContributor)
  properties: {
    principalType: 'ServicePrincipal'
    principalId: identity.properties.principalId
    roleDefinitionId: queueContributor
  }
}

output modelStorageAccount string = hostAccount.name
