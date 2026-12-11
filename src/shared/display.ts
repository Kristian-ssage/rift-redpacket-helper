/** Limit the displayed label without changing the identity used for settlement. */
export function playerDisplayName(name: string): string {
  const flat = name.replace(/[\r\n\t]+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > 32 ? `${chars.slice(0, 31).join('')}…` : flat;
}
