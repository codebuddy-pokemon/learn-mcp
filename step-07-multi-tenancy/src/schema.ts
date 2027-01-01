import type { Query } from "./db";

// Reads the design from Postgres's own catalog (the tables in which Postgres
// describes your tables), so the answer is always what the database really has.
// Nothing here reads a business row: the design is the same for every company.

// The five tables of the design, in reading order.
const TABLES = ["customers", "categories", "products", "orders", "order_items"];

export type TableDescription = {
  table: string;
  purpose: string;
  columns: { name: string; type: string; note: string | null }[];
  primaryKey: string[];
  foreignKeys: { columns: string[]; pointsTo: string; pointsToColumns: string[] }[];
  rules: string[];
};

export async function describeTables(query: Query): Promise<TableDescription[]> {
  const columns = await query<{ table: string; purpose: string; name: string; type: string; note: string | null }>(
    `SELECT t.relname AS "table", obj_description(t.oid, 'pg_class') AS purpose, a.attname AS name,
            format_type(a.atttypid, a.atttypmod) AS type, col_description(t.oid, a.attnum) AS note
     FROM pg_class t
     JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE t.relnamespace = 'public'::regnamespace AND t.relname = ANY($1)
     ORDER BY t.relname, a.attnum`,
    [TABLES],
  );

  // contype: p = primary key, f = foreign key, u = UNIQUE, c = CHECK.
  const constraints = await query<{ table: string; kind: string; columns: string[]; target: string | null; targetColumns: string[]; rule: string }>(
    `SELECT t.relname AS "table", k.contype::text AS kind, pg_get_constraintdef(k.oid) AS rule, target.relname AS target,
            ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY AS c(num, pos)
                  JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = c.num ORDER BY c.pos) AS columns,
            ARRAY(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY AS c(num, pos)
                  JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = c.num ORDER BY c.pos) AS "targetColumns"
     FROM pg_constraint k
     JOIN pg_class t ON t.oid = k.conrelid
     LEFT JOIN pg_class target ON target.oid = k.confrelid
     WHERE t.relnamespace = 'public'::regnamespace AND t.relname = ANY($1) AND k.contype IN ('p', 'f', 'u', 'c')
     ORDER BY t.relname, k.conname`,
    [TABLES],
  );

  return TABLES.map((table) => {
    const own = constraints.filter((c) => c.table === table);
    const ownColumns = columns.filter((c) => c.table === table);
    return {
      table,
      purpose: ownColumns[0]?.purpose ?? "",
      columns: ownColumns.map(({ name, type, note }) => ({ name, type, note })),
      primaryKey: own.find((c) => c.kind === "p")?.columns ?? [],
      foreignKeys: own
        .filter((c) => c.kind === "f")
        .map((c) => ({ columns: c.columns, pointsTo: c.target ?? "", pointsToColumns: c.targetColumns })),
      rules: own.filter((c) => c.kind === "u" || c.kind === "c").map((c) => c.rule),
    };
  });
}
