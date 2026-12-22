import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

const FOLD_FROM = 'áàäâéèëêíìïîóòöôúùüûñç';
const FOLD_TO = 'aaaaeeeeiiiioooouuuunc';

/** D6: trim, lower case, fold accents and collapse spaces in SQL; apply to both sides. */
export function foldSql(value: SQLWrapper | string): SQL {
  return sql`regexp_replace(translate(lower(trim(${value})), ${FOLD_FROM}, ${FOLD_TO}), '\\s+', ' ', 'g')`;
}
