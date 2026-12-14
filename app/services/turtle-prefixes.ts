// Read only leading declarations from Turtle fences. Never treat examples in
// prose, comments, or multiline RDF literals as document-wide declarations.
export function extendTurtlePrefixes(previous: ReadonlyMap<string, string>, source: string) {
  const directive = /\s*(?:#[^\r\n]*|(@?prefix)\s+((?:\p{L}[\p{L}\p{N}_.-]*)?):\s*<([a-z][a-z0-9+.-]*:[^\s<>"{}|^\x60\\]*)>(\s*\.)?)/iyu;
  let next: Map<string, string> | undefined;
  let match;
  while ((match = directive.exec(source))) {
    const [, keyword, prefix, iri, dot] = match;
    if (!keyword) continue;
    if (keyword.startsWith("@") && (keyword !== "@prefix" || !dot)) break;
    next ??= new Map(previous);
    next.set(prefix, iri);
  }
  return next ?? previous;
}
