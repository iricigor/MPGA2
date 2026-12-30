import { readFileSync } from 'node:fs'
import { defineConfig, loadEnv } from 'vite'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { validateClerkPublishableKey } from './src/clerk-config'
import { apiOrigin } from './src/api-origin.ts'
import { buildIdentity } from './src/build-identity.ts'

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

export default defineConfig(({ command, mode, isPreview }) => {
  const env = loadEnv(mode, '.', 'VITE_')
  const identity = { __GALLEB_BUILD__: JSON.stringify(buildIdentity(process.env, version, new Date())) }
  if (command === 'build') {
    validateClerkPublishableKey(
      env.VITE_CLERK_PUBLISHABLE_KEY,
      env.VITE_CLERK_ENVIRONMENT,
    )
    if (!apiOrigin(env.VITE_GALLERY_API_ORIGIN)) {
      throw new Error('VITE_GALLERY_API_ORIGIN is required for builds.')
    }
    // appearance.css needs light-dark() too, and rewriting it loses the theme's colors.
    return { define: identity, build: { cssTarget: ['chrome123', 'edge123', 'firefox120', 'safari17.5'] } }
  }
  if (isPreview) return { preview: { port: 3000, open: true } }

  const local = mode === 'local-api'
  const key = env.VITE_CLERK_PUBLISHABLE_KEY ?? 'pk_test_ZW5hYmxpbmctc2tpbmstOTkzMy5jbGVyay5hY2NvdW50cy5kZXYk'
  validateClerkPublishableKey(key, 'development')
  const origin = local ? '' : apiOrigin(env.VITE_GALLERY_API_ORIGIN || 'https://func-galleb-dev.azurewebsites.net')
  return {
    plugins: local ? [] : [basicSsl()],
    define: {
      ...identity,
      'import.meta.env.VITE_CLERK_ENVIRONMENT': JSON.stringify('development'),
      'import.meta.env.VITE_CLERK_PUBLISHABLE_KEY': JSON.stringify(key),
      'import.meta.env.VITE_GALLERY_API_ORIGIN': JSON.stringify(origin),
    },
    server: {
      port: 3000,
      strictPort: true,
      open: true,
      // Gradle locks files in the Android build output, which crashes the watcher.
      watch: { ignored: ['**/android/**'] },
      proxy: local ? {
        '^/api/(health|a|albums|favorites|featured|search|photo-search|overview)(/|\\?|$)': 'http://localhost:7071',
      } : undefined,
    },
  }
})
