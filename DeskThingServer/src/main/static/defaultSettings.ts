import { getLocalIpAddresses } from '@server/utils/address'
import { Settings, LOG_FILTER, LOG_CONTEXTS } from '@shared/types'
import { app } from 'electron'
import { EVO_SYSTEM_AUDIO_ID } from '@shared/constants/evoSystemModules'

export const defaultSettings: Settings = {
  version: app.getVersion(),
  // server
  server_LogLevel: LOG_FILTER.INFO,
  server_LogContext: [LOG_CONTEXTS.APP, LOG_CONTEXTS.CLIENT, LOG_CONTEXTS.SERVER],
  server_autoStart: false,
  server_startMinimized: false,
  server_minimizeApp: true,
  evo_playbackControlsStyle: 'photo',
  server_localIp: getLocalIpAddresses(),
  server_callbackPort: 8888,

  // device
  device_devicePort: 8891,
  device_address: '0.0.0.0',
  device_allowNetwork: false,

  // music
  music_playbackLocation: EVO_SYSTEM_AUDIO_ID,
  music_refreshInterval: 15000,

  // adb
  adb_useGlobal: false,
  adb_autoConfig: false,
  adb_autoDetect: true,
  adb_blacklist: [],

  // flags
  flag_firstClose: true,
  flag_hasOpened: false,
  flag_collectStats: false,
  flag_nerd: false
}
