import { Prisma } from "@prisma/client";
import { isLineItemPrepared } from "@/lib/subShipments";

// What a box shows about each product in it: whether it was prepped, and which services it carries.
export function boxPrepFields(
  line: { services_selected: Prisma.JsonValue; service_status: Prisma.JsonValue },
  names: Map<string, string>,
) {
  const selected = Array.isArray(line.services_selected) ? line.services_selected.map(String) : [];
  return {
    prepped: isLineItemPrepared(line as Parameters<typeof isLineItemPrepared>[0]),
    services: selected.map((code) => names.get(code) ?? code),
  };
}

export async function serviceNames(db: Prisma.TransactionClient) {
  const rows = await db.service_catalog.findMany({ select: { code: true, display_name: true } });
  return new Map(rows.map((row) => [row.code, row.display_name]));
}
