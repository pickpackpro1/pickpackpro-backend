import { compactSuccess } from "@/lib/compactJson";
import { Prisma, ShipmentStatus } from "@prisma/client";
import { ApiError, handleApiError, success } from "@/lib/apiResponse";
import { requireRole } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const RECEIVING_QUEUE_STATUSES: ShipmentStatus[] = [
  ShipmentStatus.submitted,
  ShipmentStatus.pending_arrival,
  ShipmentStatus.received,
  ShipmentStatus.in_progress,
  ShipmentStatus.prepped,
  ShipmentStatus.dispatched,
];
type ReceivingQueueStatus = "all" | "submitted" | "pending_arrival" | "received" | "in_progress" | "prepped" | "dispatched";

function positiveInt(value: string | null, fallback: number, max?: number) {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback;
  return max ? Math.min(parsed, max) : parsed;
}

function parseStatus(value: string | null): ReceivingQueueStatus {
  const normalized = String(value ?? "all").trim().toLowerCase();
  if (!normalized || normalized === "all") return "all";
  if (RECEIVING_QUEUE_STATUSES.includes(normalized as ShipmentStatus)) return normalized as ReceivingQueueStatus;
  throw new ApiError("Invalid receiving queue status", 400);
}

function openReceivingLineItemWhere(): Prisma.shipment_line_itemsWhereInput {
  return {
    OR: [
      { qty_received: null },
      { qty_discrepancy_flag: true },
      { qty_received: { lt: prisma.shipment_line_items.fields.qty_expected } },
    ],
  };
}

function statusWhere(status: ReceivingQueueStatus): Prisma.shipmentsWhereInput {
  if (status === "all") {
    return {
      status: { in: RECEIVING_QUEUE_STATUSES },
      shipment_line_items: { some: openReceivingLineItemWhere() },
    };
  }

  return {
    status,
    shipment_line_items: { some: openReceivingLineItemWhere() },
  };
}

function searchWhere(search: string | undefined): Prisma.shipmentsWhereInput | null {
  if (!search) return null;
  return {
    OR: [
      { reference: { contains: search, mode: "insensitive" } },
      { clients: { company_name: { contains: search, mode: "insensitive" } } },
      { clients: { email: { contains: search, mode: "insensitive" } } },
      {
        shipment_line_items: {
          some: {
            OR: [
              { product_name: { contains: search, mode: "insensitive" } },
              { fnsku: { contains: search, mode: "insensitive" } },
              { products: { sku: { contains: search, mode: "insensitive" } } },
              { products: { product_name: { contains: search, mode: "insensitive" } } },
            ],
          },
        },
      },
    ],
  };
}

export async function GET(req: Request) {
  try {
    await requireRole(req, ["admin", "staff"]);
    const url = new URL(req.url);
    const page = positiveInt(url.searchParams.get("page"), 1);
    const limit = positiveInt(url.searchParams.get("limit"), DEFAULT_LIMIT, MAX_LIMIT);
    const search = url.searchParams.get("search")?.trim();
    const status = parseStatus(url.searchParams.get("status"));
    const clientId = url.searchParams.get("clientId")?.trim() || undefined;
    const baseConditions = [searchWhere(search)].filter((condition): condition is Prisma.shipmentsWhereInput =>
      Boolean(condition),
    );
    const baseWhere: Prisma.shipmentsWhereInput = {
      soft_deleted_at: null,
      client_id: clientId,
      ...(baseConditions.length ? { AND: baseConditions } : {}),
    };
    const where: Prisma.shipmentsWhereInput = {
      soft_deleted_at: null,
      client_id: clientId,
      AND: [...baseConditions, statusWhere(status)],
    };

    const [shipments, total, submittedCount, pendingArrivalCount, receivedDiscrepancyCount] = await Promise.all([
      prisma.shipments.findMany({
        where,
        select: {
          id: true,
          reference: true,
          status: true,
          client_id: true,
          expected_arrival_date: true,
          actual_arrival_date: true,
          submitted_at: true,
          assigned_to: true,
          created_at: true,
          updated_at: true,
          clients: {
            select: {
              id: true,
              company_name: true,
              email: true,
              status: true,
            },
          },
          users_shipments_assigned_toTousers: {
            select: { id: true, full_name: true, email: true, role: true },
          },
          shipment_line_items: {
            select: {
              id: true,
              product_name: true,
              fnsku: true,
              barcode: true,
              qty_expected: true,
              qty_received: true,
              qty_discrepancy_flag: true,
              discrepancy_notes: true,
              products: {
                select: {
                  id: true,
                  sku: true,
                  product_name: true,
                  default_fnsku: true,
                  barcode: true,
                },
              },
            },
            orderBy: [{ display_order: "asc" }, { created_at: "asc" }],
          },
        },
        orderBy: { created_at: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.shipments.count({ where }),
      prisma.shipments.count({
        where: {
          ...baseWhere,
          status: ShipmentStatus.submitted,
          shipment_line_items: { some: openReceivingLineItemWhere() },
        },
      }),
      prisma.shipments.count({
        where: {
          ...baseWhere,
          status: ShipmentStatus.pending_arrival,
          shipment_line_items: { some: openReceivingLineItemWhere() },
        },
      }),
      prisma.shipments.count({
        where: {
          ...baseWhere,
          status: ShipmentStatus.received,
          shipment_line_items: { some: openReceivingLineItemWhere() },
        },
      }),
    ]);

    const rows = shipments.map((shipment) => {
      const lineItems = shipment.shipment_line_items.map((item) => {
        const expectedQty = Number(item.qty_expected ?? 0);
        const receivedQty = Number(item.qty_received ?? 0);
        const remainingQty = Math.max(expectedQty - receivedQty, 0);
        const differenceQty = receivedQty - expectedQty;
        return {
          id: item.id,
          shipmentItemId: item.id,
          shipment_item_id: item.id,
          productName: item.product_name ?? item.products.product_name,
          product_name: item.product_name ?? item.products.product_name,
          sku: item.products.sku,
          fnsku: item.fnsku,
          expectedQty,
          expected_qty: expectedQty,
          receivedQty,
          received_qty: receivedQty,
          remainingQty,
          remaining_qty: remainingQty,
          differenceQty,
          difference_qty: differenceQty,
          discrepancyFlag: item.qty_discrepancy_flag,
          discrepancy_flag: item.qty_discrepancy_flag,
          qtyDiscrepancyFlag: item.qty_discrepancy_flag,
          qty_discrepancy_flag: item.qty_discrepancy_flag,
          discrepancyNotes: item.discrepancy_notes,
          discrepancy_notes: item.discrepancy_notes,
        };
      });
      const totalExpectedQty = lineItems.reduce((sum, item) => sum + item.expectedQty, 0);
      const totalReceivedQty = lineItems.reduce((sum, item) => sum + Number(item.receivedQty ?? 0), 0);
      const totalRemainingQty = lineItems.reduce((sum, item) => sum + item.remainingQty, 0);
      const discrepancyCount = lineItems.filter((item) => item.qtyDiscrepancyFlag).length;
      const receivingComplete = totalRemainingQty === 0 && discrepancyCount === 0;

      return {
        id: shipment.id,
        shipmentId: shipment.id,
        shipment_id: shipment.id,
        reference: shipment.reference,
        shipmentReference: shipment.reference,
        shipment_reference: shipment.reference,
        status: shipment.status,
        clientId: shipment.client_id,
        client_id: shipment.client_id,
        clientName: shipment.clients.company_name,
        client_name: shipment.clients.company_name,
        clientEmail: shipment.clients.email,
        client_email: shipment.clients.email,
        client: {
          id: shipment.clients.id,
          companyName: shipment.clients.company_name,
          company_name: shipment.clients.company_name,
          email: shipment.clients.email,
          status: shipment.clients.status,
        },
        expectedArrivalDate: shipment.expected_arrival_date,
        expected_arrival_date: shipment.expected_arrival_date,
        actualArrivalDate: shipment.actual_arrival_date,
        actual_arrival_date: shipment.actual_arrival_date,
        submittedAt: shipment.submitted_at,
        submitted_at: shipment.submitted_at,
        assignedTo: shipment.assigned_to,
        assigned_to: shipment.assigned_to,
        assignedUser: shipment.users_shipments_assigned_toTousers,
        assigned_user: shipment.users_shipments_assigned_toTousers,
        createdAt: shipment.created_at,
        created_at: shipment.created_at,
        updatedAt: shipment.updated_at,
        updated_at: shipment.updated_at,
        lineItems,
        line_items: lineItems,
        shipmentLineItems: lineItems,
        shipment_line_items: lineItems,
        lineItemCount: lineItems.length,
        line_item_count: lineItems.length,
        totalExpectedQty,
        total_expected_qty: totalExpectedQty,
        totalReceivedQty,
        total_received_qty: totalReceivedQty,
        totalRemainingQty,
        total_remaining_qty: totalRemainingQty,
        discrepancyCount,
        discrepancy_count: discrepancyCount,
        hasOpenDiscrepancy: discrepancyCount > 0,
        has_open_discrepancy: discrepancyCount > 0,
        receivingComplete,
        receiving_complete: receivingComplete,
        units: totalExpectedQty,
      };
    });

    return compactSuccess(req, {
      rows,
      shipments: rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      submittedCount,
      submitted_count: submittedCount,
      pendingArrivalCount,
      pending_arrival_count: pendingArrivalCount,
      receivedDiscrepancyCount,
      received_discrepancy_count: receivedDiscrepancyCount,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
