import { copyFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

export default {
  plugins: [{
    name: 'copy-jriver-artwork-reader',
    setup(build) {
      build.onEnd(async (result) => {
        if (result.errors.length) return
        await mkdir(resolve('dist', 'server'), { recursive: true })
        await copyFile(resolve('server', 'jriverArtwork.ps1'), resolve('dist', 'server', 'jriverArtwork.ps1'))
      })
    }
  }]
}
