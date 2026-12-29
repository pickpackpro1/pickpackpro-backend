import { z } from "zod";
import { handleApiError, success } from "@/lib/apiResponse";
import { requireRole } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { json } from "@/lib/validation";

const schema = z.object({
  serviceType: z.string().min(1),
  status: z.enum(["PENDING", "IN_PROGRESS", "DONE", "pending", "in_progress", "done"]),
});

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const user = await requireRole(req, ["admin", "staff"]);
    const body = await json(req, schema);
    const status = body.status.toUpperCase();
    const change = {
      [body.serviceType]: status,
      [`${body.serviceType}:staffId`]: user.userId,
      ...(status === "DONE" ? { [`${body.serviceType}:completedAt`]: new Date().toISOString() } : {}),
    };
    // One statement for the whole shipment — one write per product ran past the time limit on big shipments.
    await prisma.$executeRaw`
      update shipment_line_items
      set service_status = (case when jsonb_typeof(service_status) = 'object' then service_status else '{}'::jsonb end) || ${JSON.stringify(change)}::jsonb,
          updated_at = ${new Date()}
      where shipment_id = ${params.id}::uuid
        and services_selected @> ${JSON.stringify([body.serviceType])}::jsonb
    `;
    const result = await prisma.shipment_line_items.findMany({ where: { shipment_id: params.id } });
    return success(result);
  } catch (err) {
    return handleApiError(err);
  }
}
