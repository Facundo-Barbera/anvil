// A question to the database and the values that go with it, apart from it.
export type Sql = { text: string; values: unknown[] };

const isSql = (value: unknown): value is Sql => typeof value === "object" && value !== null && "text" in value && "values" in value;

// What is filled in is sent as a value and never read as SQL, except another question, which becomes part of this one. A list
// is for any(), and what goes into a column of JSON is written with JSON.stringify.
export function sql(parts: TemplateStringsArray, ...filled: unknown[]): Sql {
  const values: unknown[] = [];
  const text = parts.reduce((before, part, index) => {
    const value = filled[index - 1];
    if (!isSql(value)) return `${before}$${values.push(value)}${part}`;
    const first = values.length;
    values.push(...value.values);
    return `${before}${value.text.replace(/\$(\d+)/g, (_, at: string) => `$${Number(at) + first}`)}${part}`;
  });
  return { text, values };
}

export const nothing = sql``;
