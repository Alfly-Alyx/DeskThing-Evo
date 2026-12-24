import { promises as fs } from 'fs';
import path from 'path';

const loudnessExeSrc = path.resolve(
  'node_modules',
  'loudness',
  'impl',
  'windows',
  'adjust_get_current_system_volume_vista_plus.exe'
);
const loudnessExeDest = path.resolve(
  'dist',
  'server',
  'adjust_get_current_system_volume_vista_plus.exe'
);
const nowPlayingSrc = path.resolve(
  'vendor',
  'n-nowplaying.win32-x64-msvc.node'
);
const nowPlayingDest = path.resolve(
  'dist',
  'server',
  'n-nowplaying.win32-x64-msvc.node'
);
const windowsMediaBridgeSrc = path.resolve('server', 'windowsMediaBridge.ps1');
const windowsMediaBridgeDest = path.resolve('dist', 'server', 'windowsMediaBridge.ps1');
const windowsVolumeBridgeSrc = path.resolve('server', 'windowsVolumeBridge.ps1');
const windowsVolumeBridgeDest = path.resolve('dist', 'server', 'windowsVolumeBridge.ps1');

export default {
  plugins: [
    {
      name: 'copy-windows-audio-binaries',
      setup(build) {
        build.onEnd(async () => {
          try {
            await fs.copyFile(loudnessExeSrc, loudnessExeDest);
            console.log('Copied loudness .exe to dist/server');
          } catch (err) {
            console.warn('Could not copy loudness .exe:', err.message);
          }

          try {
            await fs.copyFile(nowPlayingSrc, nowPlayingDest);
            console.log('Copied Windows now-playing binding to dist/server');
          } catch (err) {
            console.warn('Could not copy Windows now-playing binding:', err.message);
          }

          try {
            await fs.copyFile(windowsMediaBridgeSrc, windowsMediaBridgeDest);
            console.log('Copied Windows media bridge to dist/server');
          } catch (err) {
            console.warn('Could not copy Windows media bridge:', err.message);
          }

          try {
            await fs.copyFile(windowsVolumeBridgeSrc, windowsVolumeBridgeDest);
            console.log('Copied lightweight Windows volume bridge to dist/server');
          } catch (err) {
            console.warn('Could not copy Windows volume bridge:', err.message);
          }
          await fs.copyFile(
            path.resolve('server', 'localArtwork.ps1'),
            path.resolve('dist', 'server', 'localArtwork.ps1')
          );
        });
      }
    }
  ]
};
