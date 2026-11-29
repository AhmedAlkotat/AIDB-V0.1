import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { removeOnExit, resolveCacheDir } from './vite.cache.js'

// https://vite.dev/config/
const cacheDir = resolveCacheDir()
removeOnExit(cacheDir)

// Development only: forwards `/api` to another server (for example `npm run contract-server`), so the application can run
// in 'http' mode on ONE origin exactly as it will in deployment (the Backend behind the same host, Q-A6) and the HttpOnly
// refresh cookie works. Unset = no proxy. It never affects `vite build` or the production bundle.
//   AIDP_DEV_API_PROXY=http://127.0.0.1:5301  npm run dev
const apiProxyTarget = process.env.AIDP_DEV_API_PROXY?.trim()

export default defineConfig({
  plugins: [react()],
  // L-8 (chunk size). The application and its framework used to be ONE 786 kB chunk, which made the bundler warn (limit 500 kB). The framework
  // (React, React DOM, React Router) changes only when it is upgraded while the application changes with every release, so it is split into its
  // own chunk: a browser that already has it re-downloads only the application part after an update. Nothing is removed, lazy-loaded or
  // reordered, and the warning limit is NOT raised. The PDF library is already a separate, lazily loaded chunk.
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: 'framework', test: /node_modules[\\/](react|react-dom|react-router|scheduler)[\\/]/ }],
        },
      },
    },
  },
  ...(cacheDir ? { cacheDir } : {}),
  ...(apiProxyTarget ? { server: { proxy: { '/api': { target: apiProxyTarget, changeOrigin: false } } } } : {}),
})
