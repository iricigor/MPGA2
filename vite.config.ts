import { defineConfig, loadEnv } from 'vite'
import { validateClerkPublishableKey } from './src/clerk-config'
import { apiOrigin } from './src/api-origin.ts'

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, '.', 'VITE_')
  if (command === 'build') {
    apiOrigin(env.VITE_GALLERY_API_ORIGIN)
    validateClerkPublishableKey(
      env.VITE_CLERK_PUBLISHABLE_KEY,
      env.VITE_CLERK_ENVIRONMENT,
    )
  }
  return {
    server: {
      port: 3000,
      open: true,
      proxy: {
        '/api': 'http://localhost:7071',
      },
    },
  }
})
