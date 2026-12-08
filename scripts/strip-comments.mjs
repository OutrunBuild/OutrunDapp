// Shared comment strippers for the gate scripts. Both keep the line count, so a hit report keeps
// the source line numbers. The two behaviors differ in what a scanner sees and therefore stay
// separate:
// - deleting: /* */ block text is removed, so only its newlines survive (columns collapse); //
//   is cut at line start or after whitespace, which leaves https:// inside a string intact.
// - blanking: /* */ block text becomes spaces (line length and column offsets survive); // is
//   also cut after ; } ), so a comment that follows a delimiter is not scanned as code.

/** Block text is removed; // is cut at line start or after whitespace. */
export function stripCommentsDeletingBlocks(content) {
  const noBlock = content.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''));
  return noBlock
    .split('\n')
    .map((line) => line.replace(/(^|\s)\/\/.*$/, '$1'))
    .join('\n');
}

/** Block text is blanked with spaces; // is also cut after ; } ). */
export function stripCommentsBlankingBlocks(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[\s;})])\/\/.*$/gm, '$1');
}
