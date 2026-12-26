import { defineConfig, loadEnv } from 'vite'
import { validateClerkPublishableKey } from './src/clerk-config'

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, '.', 'VITE_')
  if (command === 'build') {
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
