import { TimeUpdater } from '@src/components/TimeUpdater'
import {
  useAppStore,
  useMappingStore,
  useMusicStore,
  useSettingsStore,
  useWebSocketStore
} from '@src/stores'
import { useTimeStore } from '@src/stores/timeStore'
import { AppTriggerButton, AppTriggerAction, AppTriggerKey } from '@src/types'
import {
  CLIENT_REQUESTS,
  ClientToDeviceData,
  DEVICE_CLIENT,
  DEVICE_DESKTHING,
  DeviceToClientCore,
  DeviceToClientData,
  EventMode
} from '@deskthing/types'
import { useRef, useEffect } from 'react'
import Logger from '@src/utils/Logger'

interface WebPageProps {
  currentView: string
}

/**
 * The `WebPage` component is responsible for rendering an iframe that displays the current view of the application. It handles various interactions between the iframe and the main application, such as triggering actions, handling button and key presses, and responding to requests for music, settings, apps, key icons, and action icons.
 *
 * The component uses several hooks to access the state and functionality of the application, including the `useAppStore`, `useMusicStore`, `useSettingsStore`, `useWebSocketStore`, and `useTimeStore`.
 *
 * The component sets up event listeners to handle messages received from the iframe, and sends data to the iframe as needed. It also sets up a timeout to send default data (music, settings, and time) to the iframe after a short delay.
 *
 * @param {WebPageProps} props - The props for the `WebPage` component.
 * @param {string} props.currentView - The current view of the application.
 * @returns {JSX.Element} - The rendered `WebPage` component.
 */
const WebPage: React.FC<WebPageProps> = ({ currentView }: WebPageProps): JSX.Element => {
  const ip = useSettingsStore((state) => state.manifest.context.ip)
  const port = useSettingsStore((state) => state.manifest.context.port)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const appSettings = useAppStore((state) => state.appSettings)
  const music = useMusicStore((state) => state.song)
  const apps = useAppStore((state) => state.apps)
  const addWebsocketListener = useWebSocketStore((state) => state.addListener)
  const sendSocket = useWebSocketStore((state) => state.send)
  const getActionUrl = useMappingStore((state) => state.getActionUrl)
  const getKeyUrl = useMappingStore((state) => state.getKeyUrl)
  const executeAction = useMappingStore((state) => state.executeAction)
  const executeKey = useMappingStore((state) => state.executeKey)
  const currentTime = useTimeStore((state) => state.currentTimeFormatted)
  const manifest = useSettingsStore((state) => state.manifest)
  // The message listener below is registered once per app view: read the
  // current values through this ref, or an app asking for the song, the
  // apps or the manifest gets the ones from when the view opened.
  const latest = useRef({ music, apps, appSettings, manifest })
  latest.current = { music, apps, appSettings, manifest }
  const appOrigin = `http://${ip}:${port}`

  // Handles triggering actions
  const handleAction = (data: AppTriggerAction) => {
    executeAction({ source: currentView, ...data.payload })
  }

  // Handles any button presses from the iframe to the main app
  const handleButton = (data: AppTriggerButton) => {
    // I did this to myself...
    const legacyMap = {
      KeyUp: EventMode.KeyUp,
      KeyDown: EventMode.KeyDown,
      Left: EventMode.ScrollLeft,
      Right: EventMode.ScrollRight,
      Up: EventMode.ScrollUp,
      Down: EventMode.ScrollDown
    }

    // This is a legacy mapping for the old way of doing things
    const legacylegacyMap = {
      Up: EventMode.KeyUp,
      Down: EventMode.KeyDown,
      Left: EventMode.ScrollLeft,
      Right: EventMode.ScrollRight
    }
    executeKey(
      data.payload.button,
      legacyMap[data.payload.mode] || legacylegacyMap[data.payload.flavor] || EventMode.KeyDown
    )
  }

  // Handles any key presses from the iframe to the main app
  const handleKey = (data: AppTriggerKey) => {
    if (data.payload.mode === EventMode.KeyDown || data.payload.mode === EventMode.KeyUp) {
      // Physical buttons are captured by the active app iframe. Replay their
      // down/up events on the client window so ButtonListener can apply the
      // same short press, long press and double press behavior everywhere.
      window.dispatchEvent(
        new KeyboardEvent(data.payload.mode === EventMode.KeyDown ? 'keydown' : 'keyup', {
          key: data.payload.id,
          code: data.payload.id,
          bubbles: true,
          cancelable: true
        })
      )
      return
    }

    executeKey(data.payload.id, data.payload.mode)
  }

  // Handles any music requests from the iframe to the main app
  const handleMusic = () => {
    send({ type: DEVICE_CLIENT.MUSIC, app: 'client', payload: latest.current.music })
  }

  // Handles any settings requests from the iframe to the main app
  const handleSettings = () => {
    send({
      type: DEVICE_CLIENT.SETTINGS,
      app: 'client',
      payload: latest.current.appSettings?.[currentView]
    })
  }

  // Handles any apps requests from the iframe to the main app
  const handleApps = () => {
    send({ type: DEVICE_CLIENT.APPS, app: 'client', payload: latest.current.apps })
  }

  // Handles any key icon requests from the iframe to the main app
  const handleKeyIcon = (
    payload: Extract<ClientToDeviceData, { request: 'key'; app: 'client'; type: 'get' }>['payload']
  ) => {
    const actionUrl = getKeyUrl(payload)
    send({
      type: payload.id,
      app: 'client',
      payload: actionUrl,
      request: 'set'
    } as DeviceToClientCore)
  }

  // Handles any action icon requests from the iframe to the main app
  const handleActionIcon = (
    payload: Extract<
      ClientToDeviceData,
      { request: 'action'; app: 'client'; type: 'get' }
    >['payload']
  ) => {
    const actionUrl = getActionUrl(payload)
    send({
      type: payload.id,
      app: 'client',
      payload: actionUrl,
      request: 'set'
    } as DeviceToClientCore)
  }

  const handleLog = (data: Extract<ClientToDeviceData, { app: 'client'; type: 'log' }>) => {
    Logger.log(data.request, currentView, data.payload.message, ...data.payload.data)
  }

  const handleManifest = () => {
    send({ type: DEVICE_CLIENT.MANIFEST, app: 'client', payload: latest.current.manifest })
  }

  const buttonHandlers = {
    button: handleButton,
    key: handleKey,
    action: handleAction,
    log: handleLog
  }

  const getRequestHandlers: {
    [key in Extract<ClientToDeviceData, { app: 'client'; type: 'get' }>['request']]: (
      data: Extract<ClientToDeviceData, { request: key; app: 'client'; type: 'get' }>['payload']
    ) => void
  } = {
    music: handleMusic,
    settings: handleSettings,
    apps: handleApps,
    key: handleKeyIcon,
    action: handleActionIcon,
    manifest: handleManifest
  }

  const send = (data: DeviceToClientData) => {
    if (iframeRef.current && iframeRef.current.contentWindow) {
      const augmentedData = { ...data, source: 'deskthing' }
      // Only to the app served by DeskThing: if the frame was navigated
      // elsewhere, the song and settings are not handed to that page.
      iframeRef.current.contentWindow.postMessage(augmentedData, appOrigin)
    }
  }

  useEffect(() => {
    const removeListener = addWebsocketListener((data) => {
      if (data.app != currentView) return

      send(data as unknown as DeviceToClientData)
    })

    return () => {
      removeListener()
    }
  }, [currentView, addWebsocketListener])

  useEffect(() => {
    if (music) {
      send({ type: DEVICE_CLIENT.MUSIC, app: 'client', payload: music })
    }
  }, [music])

  useEffect(() => {
    if (apps) {
      send({ type: DEVICE_CLIENT.APPS, app: 'client', payload: apps })
    }
  }, [apps])
  
  useEffect(() => {
    if (appSettings && appSettings[currentView]) {
      send({
        type: DEVICE_CLIENT.SETTINGS,
        app: 'client',
        payload: appSettings[currentView]
      })
    }
  }, [appSettings, currentView])
  
  useEffect(() => {
    if (currentTime) {
      send({ type: DEVICE_CLIENT.TIME, app: 'client', request: 'set', payload: currentTime })
    }
  }, [currentTime])

  useEffect(() => {
    const sendDefaultData = async () => {
      send({ type: DEVICE_CLIENT.MUSIC, app: 'client', payload: music })
      if (appSettings && appSettings[currentView]) {
        send({
          type: DEVICE_CLIENT.SETTINGS,
          app: 'client',
          payload: appSettings[currentView]
        })
      }
      currentTime &&
        send({ type: DEVICE_CLIENT.TIME, app: 'client', request: 'set', payload: currentTime })
    }

    const id = setTimeout(sendDefaultData, 1000)

    return () => clearTimeout(id)
  }, [])

  useEffect(() => {
    const handleIframeEvent = (event: MessageEvent) => {
      if (event.origin != appOrigin) return
      if (event.source !== iframeRef.current?.contentWindow) return

      const appDataRequest = event.data?.payload as ClientToDeviceData
      if (!appDataRequest || typeof appDataRequest !== 'object') return

      if (appDataRequest.app == 'client') {
        if (appDataRequest.type === CLIENT_REQUESTS.GET) {
          if (getRequestHandlers[appDataRequest.request]) {
            const handler = getRequestHandlers[appDataRequest.request] as (
              payload: typeof appDataRequest.payload
            ) => void
            handler(appDataRequest.payload)
          } else {
            Logger.error('Unknown request type: ', appDataRequest.request)
          }
        } else if ((appDataRequest.type as string) === 'button') {
          // legacy
          buttonHandlers.button(appDataRequest as unknown as AppTriggerButton)
        } else if (appDataRequest.type === 'key') {
          buttonHandlers.key(appDataRequest)
        } else if (appDataRequest.type === 'action') {
          buttonHandlers.action(appDataRequest)
        } else if (appDataRequest.type === 'log') {
          buttonHandlers.log(appDataRequest)
        }
      } else {
        sendSocket({
          type: DEVICE_DESKTHING.APP_PAYLOAD,
          payload: appDataRequest,
          app: typeof appDataRequest.app == 'string' ? appDataRequest.app : currentView
        })
      }
    }

    window.addEventListener('message', handleIframeEvent)

    return () => {
      window.removeEventListener('message', handleIframeEvent)
    }
  }, [ip, port, sendSocket, appSettings, currentView])

  return (
    <>
      <TimeUpdater />
      <iframe
        ref={iframeRef}
        key={currentView}
        src={`http://${ip}:${port}/app/${currentView}`}
        style={{ width: '100%', height: '100%', border: 'none' }}
        title="Web View"
        height="100%"
        width="100%"
      />
    </>
  )
}

export default WebPage
