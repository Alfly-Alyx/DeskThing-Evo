import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

export default defineConfig({
  // The DeskThing packager injects the Chrome 69 legacy plugin during release builds.
  plugins: [react()],
  resolve: {
    alias: {
      '@src': path.resolve(__dirname, './src')
    }
  },
  // base: '/usr/share/qt-superbird-app/webapp/'
  base: './'
})
