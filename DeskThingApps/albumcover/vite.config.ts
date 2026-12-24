import { defineConfig } from 'vite'

// The standard DeskThing CLI injects its Chrome 69 legacy build plugin.
export default defineConfig({
  base: './',
  esbuild: { jsx: 'automatic' },
  build: { target: 'chrome69' }
})
