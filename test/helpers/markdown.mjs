// Validator MarkdownV2 simplificat: primul caracter rezervat ramas neescapat, sau null. `*`, `_` si
// blocurile ``` sunt markup-ul folosit de bot, deci permise.
export function markdownError(text) {
  const rest = String(text)
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\\[_*[\]()~`>#+\-=|{}.!\\]/g, '');
  return rest.match(/[[\]()~`>#+\-=|{}.!\\]/)?.[0] ?? null;
}
