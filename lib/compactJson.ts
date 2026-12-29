import { success } from "@/lib/apiResponse";

// Our payloads expose the same list under several names (lineItems, line_items, items…). Written out as
// plain JSON that repeats megabytes. When the client says it understands it (X-Compact: 1), every repeated
// object is sent once in `t` and referenced as {"$r": index}; src/utils/compactJson.js puts it back together.
type Node = Record<string, unknown> | unknown[];

function isNode(value: unknown): value is Node {
  return Boolean(value) && typeof value === "object" && typeof (value as { toJSON?: unknown }).toJSON !== "function";
}

export function encodeCompact(root: unknown) {
  const seen = new Map<object, number>();
  const count = (value: unknown) => {
    if (!isNode(value)) return;
    const times = seen.get(value) ?? 0;
    seen.set(value, times + 1);
    if (times === 0) for (const child of Array.isArray(value) ? value : Object.values(value)) count(child);
  };
  count(root);

  const table: unknown[] = [];
  const ids = new Map<object, number>();
  const copy = (value: Node): unknown => {
    if (Array.isArray(value)) return value.map(build);
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) out[key] = build(child);
    return out;
  };
  const build = (value: unknown): unknown => {
    if (!isNode(value)) return value;
    const empty = Array.isArray(value) ? value.length === 0 : Object.keys(value).length === 0;
    if (empty || (seen.get(value) ?? 0) < 2) return copy(value);
    let id = ids.get(value);
    if (id === undefined) {
      id = table.push(null) - 1;
      ids.set(value, id);
      table[id] = copy(value);
    }
    return { $r: id };
  };
  const v = build(root);
  return { $compact: 1, v, t: table };
}

export function compactSuccess(req: Request, data: unknown, status = 200) {
  if (req.headers.get("x-compact") !== "1") return success(data, status);
  return Response.json(encodeCompact({ success: true, data }), { status, headers: { Vary: "X-Compact" } });
}
