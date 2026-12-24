const INVISIBLE_MEDIA_CHARACTERS = /[\u200B-\u200D\u2060\uFEFF]/g
const EMPTY_MEDIA_TITLE_KEYS =
  /^(?:nothing|none|unknown|nomedia|notrack|nosong|notitle|noartist|noalbum)+$/

export function getDisplayableMediaText(value: string | null | undefined): string {
  const text =
    value
      ?.normalize('NFKC')
      .replace(INVISIBLE_MEDIA_CHARACTERS, '')
      .replace(/\s+/g, ' ')
      .trim() || ''
  const placeholderKey = text.toLowerCase().replace(/[^a-z]/g, '')
  return EMPTY_MEDIA_TITLE_KEYS.test(placeholderKey) ? '' : text
}

export function hasDisplayableMediaTitle(value: string | null | undefined): boolean {
  return Boolean(getDisplayableMediaText(value))
}

/**
 * Last display-line safeguard for the old Chromium build used by DeskThing.
 * React normally receives already-sanitized metadata, but some rapid media
 * transitions can briefly restore a stale placeholder text node.
 */
export function scrubRenderedMediaPlaceholders(root: ParentNode): void {
  const containers: Element[] = []

  if (root instanceof Element && root.matches('[data-media-text]')) containers.push(root)
  containers.push(...Array.from(root.querySelectorAll('[data-media-text]')))

  for (const container of containers) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
    let textNode = walker.nextNode()

    while (textNode) {
      const rawText = textNode.textContent || ''
      if (rawText.trim() && !getDisplayableMediaText(rawText)) textNode.textContent = ''
      textNode = walker.nextNode()
    }
  }
}
