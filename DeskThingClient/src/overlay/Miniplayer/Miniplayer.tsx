import { IconArrowDown, IconPause, IconPlay } from '@src/assets/Icons'
import Key from '@src/components/ui/Key'
import { useMappingStore, useMusicStore, useSettingsStore } from '@src/stores'
import { Action, EventMode, ViewMode } from '@deskthing/types'
import React, { useEffect, useState } from 'react'
import ProgressBar from './ProgressBar'
import Button from '@src/components/ui/Button'
import { hasDisplayableMediaTitle } from '@src/utils/mediaTitle'

/**
 * The Miniplayer component is a React component that renders a mini player UI for a music player application.
 * It displays the same progress bar and playback controls on every page.
 * Size, style, and visibility continue to follow the user's global preferences.
 */
const Miniplayer: React.FC = () => {
  const miniplayer = useSettingsStore((store) => store.preferences.miniplayer)
  const theme = useSettingsStore((store) => store.preferences.theme)
  const song = useMusicStore((store) => store.song)
  const currentView = useSettingsStore((store) => store.preferences.currentView)
  const isPullTabVisible = useSettingsStore((store) => store.preferences.showPullTabs)
  const playbackControlsStyle = useSettingsStore(
    (store) => store.preferences.evoPlaybackControlsStyle || 'photo'
  )
  const [tabVisible, setTabVisible] = useState(true)
  const setMiniplayerState = useSettingsStore((store) => store.updatePreferences)

  const height = theme.scale == 'small' ? 'h-16' : theme.scale == 'medium' ? 'h-32' : 'h-48'

  const onToggleHeight = () => {
    if (miniplayer.state == ViewMode.PEEK) {
      setMiniplayerState({
        miniplayer: {
          position: miniplayer.position || 'bottom',
          state: ViewMode.HIDDEN,
          visible: miniplayer.visible ?? true
        }
      })
    } else if (miniplayer.state == ViewMode.HIDDEN) {
      setMiniplayerState({
        miniplayer: {
          position: miniplayer.position || 'bottom',
          state: ViewMode.PEEK,
          visible: miniplayer.visible ?? true
        }
      })
    }
  }

  useEffect(() => {
    setTabVisible(true)
    const timer = setTimeout(() => {
      setTabVisible(false)
    }, 2000)
    return () => clearTimeout(timer)
  }, [miniplayer.state, currentView])

  if (miniplayer.position == 'left' || !hasDisplayableMediaTitle(song?.track_name)) return null

  return (
    <div
      style={{ background: theme.background }}
      className={`absolute left-0 flex flex-col h-fit w-screen bottom-0`}
    >
      {isPullTabVisible && (
        <div
          className={`absolute rounded-t-lg flex justify-center -top-12 items-center h-12 w-24 bg-zinc-900/90 backdrop-blur-md shadow-lg transition-all duration-300 ${tabVisible ? 'opacity-100 transform translate-y-0' : 'opacity-0 transform translate-y-2'}`}
          onMouseEnter={() => setTabVisible(true)}
          onTouchStart={() => setTabVisible(true)}
        >
          <Button 
            className="hover:bg-zinc-800 rounded-full p-2 transition-colors duration-200" 
            onClick={onToggleHeight}
          >
            <IconArrowDown
              className={`w-6 h-6 ${miniplayer.state == ViewMode.HIDDEN ? 'rotate-180' : ''} transition-transform duration-200 ease-in-out`}
            />
          </Button>
        </div>
      )}
      <ProgressBar />
      <div
        className={`${miniplayer.state == ViewMode.PEEK ? height : 'h-0'} transition-[height] overflow-hidden flex w-full items-center justify-center`}
      >
        {playbackControlsStyle === 'legacy' ? (
          <LegacyPlaybackControls />
        ) : (
          <PhotoPlaybackControls />
        )}
      </div>
    </div>
  )
}

interface DynamicActionProps {
  keyId?: string
  children?: React.ReactNode
  className?: string
  keyClassName?: string
}

const playbackIconClassName = 'h-[68%] w-[68%]'

const PhotoShuffleIcon: React.FC = () => (
  <svg
    aria-hidden="true"
    viewBox="0 0 32 32"
    className={playbackIconClassName}
    fill="none"
    stroke="currentColor"
    strokeWidth="2.6"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M3 8h3.5c3.6 0 5.5 2.1 7.3 4.7l5 7.2c1.6 2.3 3.1 4.1 6.4 4.1H29" />
    <path d="m24 19 5 5-5 5" />
    <path d="M3 24h3.5c3.6 0 5.5-2.1 7.3-4.7l5-7.2C20.4 9.8 21.9 8 25.2 8H29" />
    <path d="m24 3 5 5-5 5" />
  </svg>
)

const PhotoRepeatIcon: React.FC = () => (
  <svg
    aria-hidden="true"
    viewBox="0 0 32 32"
    className={playbackIconClassName}
    fill="none"
    stroke="currentColor"
    strokeWidth="2.6"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m23 3 6 5-6 5" />
    <path d="M29 8H9a6 6 0 0 0-6 6v1" />
    <path d="m9 29-6-5 6-5" />
    <path d="M3 24h20a6 6 0 0 0 6-6v-1" />
  </svg>
)

const PhotoPreviousIcon: React.FC = () => (
  <svg
    aria-hidden="true"
    viewBox="0 0 32 32"
    className="h-[66%] w-[66%]"
    fill="currentColor"
  >
    <rect x="4" y="5" width="2.5" height="22" rx="1.25" />
    <path d="M27 5.5 9 16l18 10.5z" />
  </svg>
)

const PhotoNextIcon: React.FC = () => (
  <svg
    aria-hidden="true"
    viewBox="0 0 32 32"
    className="h-[66%] w-[66%]"
    fill="currentColor"
  >
    <path d="M5 5.5 23 16 5 26.5z" />
    <rect x="25.5" y="5" width="2.5" height="22" rx="1.25" />
  </svg>
)

const PhotoPlaybackControls: React.FC = () => {
  const song = useMusicStore((store) => store.song)
  const previous = useMusicStore((store) => store.previous)
  const next = useMusicStore((store) => store.next)
  const play = useMusicStore((store) => store.play)
  const pause = useMusicStore((store) => store.pause)
  const setShuffle = useMusicStore((store) => store.setShuffle)
  const setRepeat = useMusicStore((store) => store.setRepeat)

  const toggleRepeat = () => {
    setRepeat(song?.repeat_state === 'off' ? 'context' : 'off')
  }

  return (
    <div
      data-evo-playback-controls
      data-evo-playback-style="photo"
      className="flex h-[90%] w-[90%] items-center justify-between bg-black text-white"
    >
      <button
        aria-label="Lecture aléatoire"
        className="flex h-full w-1/5 items-center justify-center"
        onClick={setShuffle}
      >
        <PhotoShuffleIcon />
      </button>
      <button
        aria-label="Piste précédente"
        className="flex h-full w-1/5 items-center justify-center"
        onClick={previous}
      >
        <PhotoPreviousIcon />
      </button>
      <button
        aria-label={song?.is_playing ? 'Pause' : 'Lecture'}
        className="flex h-full w-1/5 items-center justify-center"
        onClick={song?.is_playing ? pause : play}
      >
        <span className="flex h-[104px] w-[104px] items-center justify-center rounded-full bg-white text-black">
          {song?.is_playing ? (
            <IconPause color="#000000" className="h-[58%] w-[58%]" />
          ) : (
            <IconPlay color="#000000" className="h-[62%] w-[62%] translate-x-[4%]" />
          )}
        </span>
      </button>
      <button
        aria-label="Piste suivante"
        className="flex h-full w-1/5 items-center justify-center"
        onClick={next}
      >
        <PhotoNextIcon />
      </button>
      <button
        aria-label="Répétition"
        className="flex h-full w-1/5 items-center justify-center"
        onClick={toggleRepeat}
      >
        <PhotoRepeatIcon />
      </button>
    </div>
  )
}

const LegacyPlaybackControls: React.FC = () => (
  <div
    data-evo-playback-controls
    data-evo-playback-style="legacy"
    className="flex h-[90%] w-[90%] items-center justify-between bg-[#303849]"
  >
    <DynamicAction
      keyId="DynamicAction1"
      className="!flex-none w-1/5"
      keyClassName="w-full h-full p-2"
    />
    <DynamicAction
      keyId="DynamicAction3"
      className="!flex-none w-1/5"
      keyClassName="w-full h-full p-2"
    />
    <DynamicAction
      keyId="Action6"
      className="!flex-none w-1/5"
      keyClassName="w-full h-full"
    />
    <DynamicAction
      keyId="Action7"
      className="!flex-none w-1/5"
      keyClassName="w-full h-full p-2"
    />
    <DynamicAction
      keyId="DynamicAction2"
      className="!flex-none w-1/5"
      keyClassName="w-full h-full p-2"
    />
  </div>
)

const DynamicAction: React.FC<DynamicActionProps> = ({
  keyId,
  children,
  className = '',
  keyClassName = 'w-1/2 h-full'
}) => {
  const getButtonAction = useMappingStore((state) => state.getButtonAction)
  const [action, setAction] = useState<Action>()

  useEffect(() => {
    const action = getButtonAction(keyId, EventMode.KeyDown)
    setAction(action)
  }, [])

  if (keyId && (!action || action.id == 'hidden')) return null

  return (
    <div className={`${className} animate-drop flex-grow h-full`}>
      {keyId && <Key className={keyClassName} keyId={keyId} />}
      {children}
    </div>
  )
}

export default Miniplayer
