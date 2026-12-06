// Fixture for tests/supabaseErrorCheck.test.ts. Each "BAD" line must be reported, each "OK" line must not.
import { createClient } from "@supabase/supabase-js";

const db = createClient("https://x.example", "key");
const client = db; // any name: detection is by type

export async function samples() {
  const { data } = await db.from("t").select("*"); // BAD: destructured without error
  const { data: rows, count } = await client.from("t").select("*", { count: "exact" }); // BAD: renamed, still no error
  await db.from("t").insert({ a: 1 }); // BAD: result discarded
  db.from("t").select("*").then(({ data: d }) => d); // BAD: callback destructures without error

  const { data: ok1, error } = await db.from("t").select("*"); // OK: reads error
  if (error) throw error;
  const { error: e2 } = await db.from("t").delete().eq("id", 1); // OK: only error
  const { ...whole } = await db.from("t").select("*"); // OK: rest keeps error
  const res = await db.from("t").select("*"); // OK: not destructured (whole result kept)
  const { data: url } = db.storage.from("b").getPublicUrl("p"); // OK: not a result with an error
  const { a } = { a: 1 }; // OK: not Supabase
  return [data, rows, count, ok1, e2, whole, res, url, a];
}
