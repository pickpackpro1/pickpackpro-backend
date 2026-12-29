import { compactSuccess } from "@/lib/compactJson";
import { handleApiError, success } from "@/lib/apiResponse";
import { requireRole } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// The staff page shows counts and headers here; full products and boxes made this 1.2 MB on every visit.
const shipmentHeaderSelect = {
  id: true,
  reference: true,
  status: true,
  client_id: true,
  assigned_to: true,
  expected_arrival_date: true,
  actual_arrival_date: true,
  created_at: true,
  updated_at: true,
  clients: { select: { id: true, company_name: true } },
  _count: { select: { shipment_line_items: true, outbound_boxes: true } },
} as const;

export async function GET(req: Request) {
  try {
    const user = await requireRole(req, ["admin", "staff"]);
    const today = new Date();
    today.setHours(23, 59, 59, 999);

    const [
      myAssignedShipments,
      unassignedShipments,
      pendingArrivals,
      awaitingFbaLabels,
      myCheckIns,
    ] = await Promise.all([
      prisma.shipments.findMany({
        where: {
          assigned_to: user.userId,
          status: { notIn: ["completed", "dispatched"] },
          soft_deleted_at: null,
        },
        select: shipmentHeaderSelect,
        orderBy: { expected_arrival_date: "asc" },
      }),
      prisma.shipments.findMany({
        where: {
          assigned_to: null,
          status: { in: ["received", "in_progress"] },
          soft_deleted_at: null,
        },
        select: shipmentHeaderSelect,
        orderBy: { expected_arrival_date: "asc" },
      }),
      prisma.shipments.findMany({
        where: {
          status: { in: ["pending_arrival", "submitted"] },
          expected_arrival_date: { lte: today },
          soft_deleted_at: null,
        },
        select: shipmentHeaderSelect,
        orderBy: { expected_arrival_date: "asc" },
      }),
      prisma.outbound_boxes.findMany({
        where: {
          fba_shipping_label_file_id: null,
          pallet_id: null,
          shipments: { status: "prepped", soft_deleted_at: null },
        },
        select: { id: true, shipment_id: true, box_number: true, box_type: true, created_at: true, shipments: { select: shipmentHeaderSelect } },
        orderBy: { created_at: "asc" },
      }),
      prisma.staff_check_ins.findMany({
        where: { user_id: user.userId, checked_out_at: null },
        include: { shipments: { select: shipmentHeaderSelect } },
        orderBy: { checked_in_at: "desc" },
      }),
    ]);

    return compactSuccess(req, {
      myAssignedShipments,
      unassignedShipments,
      pendingArrivals,
      awaitingFbaLabels,
      myCheckIns,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
