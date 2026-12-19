/**
 * SQL for a typed search, whatever the accents, case, spaces and punctuation: « pokemon » finds « Pokémon »,
 * « spiderman » « Spider-Man », « lattaque » « L'Attaque des Titans » (`nexus_fold`, 029_search.sql). Text the
 * fold leaves empty (other scripts on some servers) is still found as typed.
 *
 * With `fuzzy`, close spellings too, word by word: every word typed has to be in the title, a word of 4 letters
 * or more may be misspelt (« pokemn », « harry poter », « interstelar »: pg_trgm's word_similarity), a shorter
 * word or a number has to be there as it is (« saison 2 » never finds « Saison 3 », « le roi lion » never
 * « Le Roi Arthur »). `order` puts what contains the search first, then the close spellings, best first:
 * append the usual sort after it.
 *
 * The search is added to `params`; the SQL refers to it by its place there.
 */
export const FUZZY_WORD_SIMILARITY = 0.6

export function searchSql(cols: string[], search: string, params: unknown[], fuzzy = false): { where: string; order: string } {
  params.push(search)
  return searchSqlAt(cols, `$${params.length}`, fuzzy)
}

/** The same with the search already in the parameters, at placeholder `p` (several column sets, one parameter). */
export function searchSqlAt(cols: string[], p: string, fuzzy = false): { where: string; order: string } {
  const q = `replace(nexus_fold(${p}), ' ', '')`
  const contains = cols.map((c) => `replace(nexus_fold(${c}), ' ', '') LIKE '%' || ${q} || '%'`).join(' OR ')
  const asTyped = cols.map((c) => `strpos(lower(${c}), lower(${p})) > 0`).join(' OR ')
  // COALESCE: a NULL column (no original title) makes the test NULL, which would not sort as false
  const exact = `COALESCE((${q} <> '' AND (${contains})) OR ${asTyped}, false)`
  if (!fuzzy) return { where: exact, order: '' }

  const text = `concat_ws(' ', ${cols.map((c) => `nexus_fold(${c})`).join(', ')})`
  const wordThere = `CASE WHEN char_length(w) >= 4 AND w !~ '[0-9]' THEN word_similarity(w, ${text}) >= ${FUZZY_WORD_SIMILARITY}
                          ELSE ' ' || ${text} || ' ' LIKE '% ' || w || ' %' END`
  const close = `(${q} <> '' AND NOT EXISTS (
      SELECT 1 FROM regexp_split_to_table(nexus_fold(${p}), ' ') AS w WHERE w <> '' AND NOT (${wordThere})))`
  return {
    where: `(${exact} OR ${close})`,
    order: `${exact} DESC, CASE WHEN ${exact} THEN 0 ELSE word_similarity(nexus_fold(${p}), ${text}) END DESC, `,
  }
}
