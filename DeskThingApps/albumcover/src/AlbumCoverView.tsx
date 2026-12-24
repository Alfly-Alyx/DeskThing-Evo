import type { AppSettings, SongData } from '@deskthing/types'
import type { CSSProperties } from 'react'
import { getArtworkStyle, getImageFit, getMediaText } from './albumCover.js'
import { useArtworkContrast } from './useArtworkContrast'

interface AlbumCoverViewProps {
  song?: SongData
  settings?: AppSettings
  artwork: string | null
  clock?: string
  onArtworkLoad?: () => void
  onArtworkError?: () => void
}

/** Vinyl's centered album / title / artist layout, with artwork instead of a record. */
export default function AlbumCoverView({
  song, settings, artwork, clock = '', onArtworkLoad, onArtworkError
}: AlbumCoverViewProps) {
  const media = getMediaText(song)
  const { container, contrast } = useArtworkContrast(artwork, getImageFit(settings),
    [media.album, media.title, media.artist, clock].join('\n'))
  const contrastStyle = {
    '--metadata-scrim': contrast.metadata.scrim,
    '--clock-scrim': contrast.clock.scrim,
    '--metadata-shadow': contrast.metadata.shadow,
    '--clock-shadow': contrast.clock.shadow
  } as CSSProperties
  return (
    <main ref={container} className="album-cover" style={contrastStyle} aria-label="Pochette de l’album en cours">
      {artwork && (
        <img
          key={artwork}
          className="album-cover__image"
          src={artwork}
          alt=""
          draggable={false}
          style={getArtworkStyle(settings)}
          onLoad={onArtworkLoad}
          onError={onArtworkError}
        />
      )}
      {clock && <p className="album-cover__clock" style={{ color: contrast.clock.color }}>{clock}</p>}
      <div data-media-text className="album-cover__metadata" style={{ color: contrast.metadata.color }}>
        {media.album && <p className="album-cover__album">{media.album}</p>}
        {media.title && <p className="album-cover__title">{media.title}</p>}
        {media.artist && <p className="album-cover__artist">{media.artist}</p>}
      </div>
    </main>
  )
}
