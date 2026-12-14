// Opening a web page outside the app, in the system's browser. The test seam
// (`CORKBOARD_OPEN_URL_LOG`) writes the address to a file instead, so the end-to-end test can see
// what a click would have opened without a browser coming up.

import { appendFileSync } from 'node:fs'

/** Opens `url` with `open` (the shell's), or logs it to the test seam's file. */
export async function openUrl(url: string, open: (url: string) => Promise<void>): Promise<void> {
  const log = process.env.CORKBOARD_OPEN_URL_LOG
  if (log) {
    appendFileSync(log, `${url}\n`)
    return
  }
  await open(url)
}
