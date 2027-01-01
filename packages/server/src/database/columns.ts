import pg from "pg";

// A row is as it would be in JSON: a moment is text with every digit that the database has, so that one that is sent back is
// still the same, and no number is text.
const readers: Record<number, (value: string) => unknown> = {
  [pg.types.builtins.TIMESTAMPTZ]: (value) => value.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"),
  [pg.types.builtins.INT8]: Number,
  [pg.types.builtins.NUMERIC]: Number,
};

export const types: pg.CustomTypesConfig = { getTypeParser: (id) => readers[id] ?? pg.types.getTypeParser(id) };
