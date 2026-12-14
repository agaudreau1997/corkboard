// A diff's lines as the Conversation view draws an edit opened in it (ConversationView.tsx): a few
// lines in a narrow column, for which a code editor each would be a lot (the Changes view's whole
// files are in Monaco's diff editor, ChangesView.tsx). Each line is coloured by its kind and carries
// its numbers: in the old file and the new (`both`), or the one it has (`one`), which leaves the
// narrow conversation column more room for the text.

import type { DiffLine } from '@shared/changes'

export function DiffLines({ lines, numbers = 'both' }: { lines: DiffLine[]; numbers?: 'both' | 'one' }) {
  return (
    <div className="diff-lines">
      {lines.map((l, i) => (
        <div key={i} className={`ln d-${l.kind}`}>
          {numbers === 'both' ? (
            <>
              <span className="no">{l.old ?? ''}</span>
              <span className="no">{l.new ?? ''}</span>
            </>
          ) : (
            <span className="no">{l.kind === 'del' ? (l.old ?? '') : (l.new ?? '')}</span>
          )}
          <span className="tx">
            {l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : l.kind === 'ctx' ? ' ' : ''}
            {l.text}
          </span>
        </div>
      ))}
    </div>
  )
}
