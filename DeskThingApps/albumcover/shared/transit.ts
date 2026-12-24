export type ArtworkLookup = {
  app?: 'albumcover'
  type: 'artwork_lookup'
  request: 'resolve'
  clientId?: string
  payload: {
    requestId?: string
    id?: string | null
    device_id?: string | null
    track_name?: string | null
    artist?: string | null
    album?: string | null
  }
}

export type ArtworkResult = {
  type: 'artwork_result'
  request: 'resolved'
  clientId?: string
  payload: { key: string; url: string | null; requestId?: string }
}
