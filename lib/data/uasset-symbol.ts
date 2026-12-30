/** UAsset family entries of one chain's deployment contract table, in declaration order:
 *  `[symbol, lowercased address]` for every `UAsset.<SYM>` key. Callers own duplicate policy
 *  and output shape. */
export function uAssetSymbolEntries(
  addresses: Readonly<Record<string, string>>,
): Array<[symbol: string, address: string]> {
  const entries: Array<[symbol: string, address: string]> = [];
  for (const [key, address] of Object.entries(addresses)) {
    if (key.startsWith('UAsset.')) {
      entries.push([key.slice('UAsset.'.length), address.toLowerCase()]);
    }
  }
  return entries;
}
