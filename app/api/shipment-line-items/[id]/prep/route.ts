import { Prisma } from "@prisma/client";
import { z } from "zod";
import { ApiError, handleApiError, success } from "@/lib/apiResponse";
import { requireRole } from "@/lib/auth";
import { normalizeServiceCode } from "@/lib/businessLogic";
import { boxPrepFields, serviceNames } from "@/lib/linePrep";
import { prisma } from "@/lib/prisma";
import { json } from "@/lib/validation";

type Statuses = Record<string, unknown>;

const schema = z.object({
  prepped: z.boolean(),
  // Extra services staff ticked on the floor, on top of what the client asked for.
  extraServices: z.array(z.string()).max(20).default([]),
});

// Services staff can add per product while scanning.
const addableWhere = { active: true, billable: true, unit_type: "per_unit" as const, code: { notIn: ["custom_service", "testing_custom"] } };

function describe(item: { services_selected: Prisma.JsonValue; service_status: Prisma.JsonValue }) {
  const selected = Array.isArray(item.services_selected) ? item.services_selected.map(String) : [];
  const statuses = (item.service_status ?? {}) as Statuses;
  return selected.map((code) => ({
    code,
    status: String(statuses[code] ?? "PENDING"),
    addedByStaff: Boolean(statuses[`${code}:addedAtScan`]),
  }));
}

export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    await requireRole(req, ["admin", "staff"]);
    const item = await prisma.shipment_line_items.findUnique({ where: { id: params.id } });
    if (!item) throw new ApiError("Shipment line item not found", 404);
    const [addable, names] = await Promise.all([
      prisma.service_catalog.findMany({ where: addableWhere, orderBy: { sort_order: "asc" }, select: { code: true, display_name: true } }),
      serviceNames(prisma),
    ]);
    return success({
      services: describe(item).map((service) => ({ ...service, name: names.get(service.code) ?? service.code })),
      addable: addable.map((row) => ({ code: row.code, name: row.display_name })),
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const user = await requireRole(req, ["admin", "staff"]);
    const body = await json(req, schema);
    const result = await prisma.$transaction(
      async (tx) => {
        const item = await tx.shipment_line_items.findUnique({ where: { id: params.id } });
        if (!item) throw new ApiError("Shipment line item not found", 404);
        const addable = new Set((await tx.service_catalog.findMany({ where: addableWhere, select: { code: true } })).map((row) => row.code));
        const extras = [...new Set(body.extraServices.map(normalizeServiceCode))];
        const unknown = extras.find((code) => !addable.has(code));
        if (unknown) throw new ApiError(`Unknown service: ${unknown}`, 422);

        const statuses: Statuses = { ...((item.service_status ?? {}) as Statuses) };
        // Keep everything the client asked for; staff-added ones follow the latest ticks.
        const kept = describe(item).filter((service) => !service.addedByStaff || extras.includes(service.code)).map((service) => service.code);
        const selected = [...new Set([...kept, ...extras])];
        for (const service of describe(item)) {
          if (!selected.includes(service.code)) {
            for (const key of Object.keys(statuses)) if (key === service.code || key.startsWith(`${service.code}:`)) delete statuses[key];
          }
        }
        const received = item.qty_received ?? 0;
        const done = body.prepped && received > 0;
        for (const code of selected) {
          if (!(item.services_selected as string[] | null)?.includes(code)) statuses[`${code}:addedAtScan`] = true;
          statuses[code] = done ? "DONE" : "PENDING";
          statuses[`${code}:unitsDone`] = done ? received : 0;
          if (done) {
            statuses[`${code}:staffId`] = user.userId;
            statuses[`${code}:completedAt`] = new Date().toISOString();
          }
        }
        const updated = await tx.shipment_line_items.update({
          where: { id: item.id },
          data: { services_selected: selected, service_status: statuses as Prisma.InputJsonValue, updated_at: new Date() },
        });

        // Boxes already holding this product show the new prep state too.
        const fields = boxPrepFields(updated, await serviceNames(tx));
        const boxes = await tx.outbound_boxes.findMany({ where: { shipment_id: item.shipment_id, dispatched_at: null } });
        for (const box of boxes) {
          const contents = Array.isArray(box.contents) ? (box.contents as Prisma.JsonObject[]) : [];
          if (!contents.some((entry) => entry?.shipmentItemId === item.id)) continue;
          await tx.outbound_boxes.update({
            where: { id: box.id },
            data: { contents: contents.map((entry) => (entry?.shipmentItemId === item.id ? { ...entry, ...fields } : entry)) },
          });
        }

        const lines = await tx.shipment_line_items.findMany({ where: { shipment_id: item.shipment_id } });
        if (lines.every((line) => line.qty_received !== null && boxPrepFields(line, new Map()).prepped)) {
          await tx.shipments.updateMany({
            where: { id: item.shipment_id, status: { in: ["received", "in_progress"] } },
            data: { status: "prepped", updated_at: new Date() },
          });
        }
        await tx.audit_logs.create({
          data: {
            user_id: user.userId,
            user_email: user.email,
            user_role: user.role,
            action: "service.prep_recorded",
            entity_type: "service",
            entity_id: item.id,
            before_value: { services: item.services_selected, status: item.service_status } as Prisma.InputJsonValue,
            after_value: { services: selected, prepped: done },
          },
        });
        return { prepped: done, services: fields.services };
      },
      { maxWait: 10_000, timeout: 30_000 },
    );
    return success(result);
  } catch (err) {
    return handleApiError(err);
  }
}
