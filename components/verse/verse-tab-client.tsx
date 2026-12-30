'use client'

// Client twin of the SSR panel builder (verse-tab-content.tsx): the tab-data route returns
// plain JSON, so hidden panels render here from the same props the server builder passes.
// Same null/degrade semantics — every getter the server builder would run has already run
// in the loader, so nothing here fetches. The panel switch lives in the neutral view builder
// (verse-tab-view.tsx), shared with the server builder.

export { buildVerseTabPanelView as buildVerseTabPanelClient } from './verse-tab-view'
