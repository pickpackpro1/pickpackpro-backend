import ExcelJS from "exceljs";
import { ApiError, handleApiError } from "@/lib/apiResponse";
import { requireClientAccess, requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

type Entry = Record<string, unknown>;

const num = (value: unknown) => Number(value ?? 0) || 0;
const itemIdOf = (entry: Entry) => String(entry.shipmentItemId ?? entry.shipment_item_id ?? entry.lineItemId ?? entry.line_item_id ?? "");

// One Excel sheet of every box in a shipment: what the client needs to build FBA box and shipping labels.
export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    const user = await requireUser(req);
    const shipment = await prisma.shipments.findUnique({
      where: { id: params.id },
      include: {
        outbound_boxes: { orderBy: { box_number: "asc" } },
        shipment_line_items: { include: { products: { select: { sku: true } } } },
      },
    });
    if (!shipment || shipment.soft_deleted_at) throw new ApiError("Shipment not found", 404);
    if (user.role === "client") await requireClientAccess(req, shipment.client_id);

    const lines = new Map(shipment.shipment_line_items.map((line) => [line.id, line]));
    const boxes = shipment.outbound_boxes.filter((box) => box.box_type !== "pallet");

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Boxes");
    sheet.columns = [
      { header: "Shipment ID", key: "shipment", width: 22 },
      { header: "Box number", key: "box", width: 12 },
      { header: "Box weight (kg)", key: "weight", width: 16 },
      { header: "Length (cm)", key: "l", width: 12 },
      { header: "Width (cm)", key: "w", width: 12 },
      { header: "Height (cm)", key: "h", width: 12 },
      { header: "Dimensions (L x W x H cm)", key: "dims", width: 26 },
      { header: "SKU", key: "sku", width: 22 },
      { header: "FNSKU", key: "fnsku", width: 16 },
      { header: "Quantity in box", key: "qty", width: 16 },
      { header: "Expected qty (shipment)", key: "expected", width: 22 },
      { header: "Received qty (shipment)", key: "received", width: 22 },
      { header: "Discrepancy (received - expected)", key: "diff", width: 32 },
      { header: "Total units in box", key: "total", width: 18 },
    ];

    for (const box of boxes) {
      const entries = (Array.isArray(box.contents) ? box.contents : []) as Entry[];
      const total = entries.reduce((sum, entry) => sum + num(entry.quantity ?? entry.qty ?? entry.units), 0);
      const label = box.manual_box_number || box.box_number;
      const base = {
        shipment: shipment.reference,
        box: label,
        weight: num(box.weight_kg),
        l: num(box.length_cm),
        w: num(box.width_cm),
        h: num(box.height_cm),
        dims: `${num(box.length_cm)} x ${num(box.width_cm)} x ${num(box.height_cm)}`,
        total,
      };
      if (!entries.length) sheet.addRow(base);
      for (const entry of entries) {
        const line = lines.get(itemIdOf(entry));
        const expected = line?.qty_expected ?? null;
        const received = line?.qty_received ?? null;
        sheet.addRow({
          ...base,
          sku: String(entry.sku ?? entry.sellerSku ?? line?.products.sku ?? ""),
          fnsku: line?.fnsku ?? "",
          qty: num(entry.quantity ?? entry.qty ?? entry.units),
          expected,
          received,
          diff: expected !== null && received !== null ? received - expected : "",
        });
      }
    }

    const summary = workbook.addWorksheet("Discrepancies");
    summary.columns = [
      { header: "SKU", key: "sku", width: 22 },
      { header: "FNSKU", key: "fnsku", width: 16 },
      { header: "Expected", key: "expected", width: 12 },
      { header: "Received", key: "received", width: 12 },
      { header: "In boxes", key: "boxed", width: 12 },
      { header: "Discrepancy", key: "diff", width: 14 },
      { header: "Notes", key: "notes", width: 40 },
    ];
    const boxedById = new Map<string, number>();
    for (const box of boxes)
      for (const entry of (Array.isArray(box.contents) ? box.contents : []) as Entry[])
        boxedById.set(itemIdOf(entry), (boxedById.get(itemIdOf(entry)) ?? 0) + num(entry.quantity ?? entry.qty ?? entry.units));
    for (const line of shipment.shipment_line_items) {
      const received = line.qty_received;
      summary.addRow({
        sku: line.products.sku,
        fnsku: line.fnsku,
        expected: line.qty_expected,
        received,
        boxed: boxedById.get(line.id) ?? 0,
        diff: received === null ? "" : received - line.qty_expected,
        notes: line.discrepancy_notes ?? "",
      });
    }

    for (const ws of [sheet, summary]) {
      ws.getRow(1).font = { bold: true };
      ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
      ws.views = [{ state: "frozen", ySplit: 1 }];
    }

    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    return new Response(buffer, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${shipment.reference}-boxes.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}
