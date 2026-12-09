import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// One id per build. The page compares it with /version.json (served no-cache) to tell staff
// that a newer page was deployed while their tab stayed open (W2).
const BUILD_ID = `${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 8)}`

function versionFile(): Plugin {
  return {
    name: 'version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD_ID }) })
    },
  }
}

// Dev: the staff API (FastAPI) runs on 127.0.0.1:8001 and the browser only talks to Vite,
// so the lc_session cookie stays same-origin. The proxy streams responses, so the SSE
// endpoint /api/events passes through unbuffered.
export default defineConfig({
  plugins: [react(), versionFile()],
  define: {
    __BUILD_ID__: JSON.stringify(BUILD_ID),
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8001',
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
})
