import { HashRouter } from 'react-router-dom'
import NavRouter from './components/nav/Router'
import Overlays from './overlay'
import { WebSocketListener } from '@src/components/websocketListener'
import { ButtonListener } from './components/buttonListener'
import ErrorBoundary from '@src/pages/error/ErrorBoundary'
import { SwipeListener } from './components/SwipeListener'
import { ConnectionSleepManager } from './components/connectionSleepManager'
import { useEffect } from 'react'
import { scrubRenderedMediaPlaceholders } from './utils/mediaTitle'

function App() {
  useEffect(() => {
    const setVh = () => {
      const vh = window.innerHeight * 0.01
      document.documentElement.style.setProperty('--vh', `${vh * 100}px`)
    }

    setVh()
    window.addEventListener('resize', setVh)
    return () => window.removeEventListener('resize', setVh)
  }, [])

  useEffect(() => {
    const scrub = () => scrubRenderedMediaPlaceholders(document)
    scrub()

    const observer = new MutationObserver(scrub)
    observer.observe(document.body, { childList: true, characterData: true, subtree: true })
    return () => observer.disconnect()
  }, [])

  return (
    <HashRouter>
      <ErrorBoundary>
        <WebSocketListener />
        <ConnectionSleepManager />
        <ButtonListener />
        <SwipeListener />
        <Overlays>
          <NavRouter />
        </Overlays>
      </ErrorBoundary>
    </HashRouter>
  )
}

export default App
