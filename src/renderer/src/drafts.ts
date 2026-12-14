// The messages typed into a session's Conversation box and not sent yet, per session (its
// terminal's id): kept while another view shows, and added to from elsewhere (the Files view's
// quick open puts `@path` in it), which a box on screen hears at once.

const drafts = new Map<string, string>()
const listeners = new Map<string, Set<(text: string) => void>>()

export function draftOf(id: string): string {
  return drafts.get(id) ?? ''
}

export function setDraft(id: string, text: string): void {
  if (text) drafts.set(id, text)
  else drafts.delete(id)
}

/** Adds text at the end of a session's draft, a space apart, and tells its box if one is on screen. */
export function addToDraft(id: string, text: string): void {
  const now = draftOf(id)
  const next = !now ? text : /\s$/.test(now) ? now + text : `${now} ${text}`
  setDraft(id, next)
  for (const hear of listeners.get(id) ?? []) hear(next)
}

/** Hears what is added to a session's draft from elsewhere, while its box is on screen. */
export function onDraft(id: string, hear: (text: string) => void): () => void {
  if (!listeners.has(id)) listeners.set(id, new Set())
  listeners.get(id)!.add(hear)
  return () => listeners.get(id)?.delete(hear)
}
