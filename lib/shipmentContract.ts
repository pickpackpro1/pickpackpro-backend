import { buildServiceTasks, serviceTaskItemSelect } from "@/lib/serviceTasks";
import { Prisma } from "@prisma/client";
import { boxNumberResponseFields } from "@/lib/boxNumbers";
import { publicSubShipmentStatusFields } from "@/lib/subShipments";
import { bucketFor, supabaseAdmin } from "@/lib/supabase";

export const shipmentContractInclude = {
  clients: true,
  shipment_line_items: {
    include: {
      products: true,
      uploaded_files: true,
    },
  },
  outbound_boxes: {
    include: {
      uploaded_files: true,
      pallet: { select: { id: true, box_number: true, manual_box_number: true, pallet_number: true, box_type: true, dispatched_at: true } },
      sub_shipments: { select: { id: true, reference: true, status: true, sequence_no: true } },
      pallet_children: {
        include: {
          uploaded_files: true,
          sub_shipments: { select: { id: true, reference: true, status: true, sequence_no: true } },
        },
        orderBy: { box_number: "asc" },
      },
    },
    orderBy: { box_number: "asc" },
  },
  sub_shipments: {
    orderBy: { sequence_no: "asc" },
    include: {
      sub_shipment_items: {
        include: {
          shipment_line_items: {
            include: { products: true, uploaded_files: true },
          },
        },
      },
      outbound_boxes: {
        include: {
          uploaded_files: true,
          pallet: { select: { id: true, box_number: true, manual_box_number: true, pallet_number: true, box_type: true, dispatched_at: true } },
          sub_shipments: { select: { id: true, reference: true, status: true, sequence_no: true } },
          pallet_children: {
            include: {
              uploaded_files: true,
              sub_shipments: { select: { id: true, reference: true, status: true, sequence_no: true } },
            },
            orderBy: { box_number: "asc" },
          },
        },
        orderBy: { box_number: "asc" },
      },
    },
  },
  staff_check_ins: true,
} satisfies Prisma.shipmentsInclude;

type ShipmentContractPayload = Prisma.shipmentsGetPayload<{ include: typeof shipmentContractInclude }>;

function safeJsonArray(value: Prisma.JsonValue | null | undefined): unknown[] {
  return Array.isArray(value) ? value : [];
}

function safeJsonObject(value: Prisma.JsonValue | null | undefined): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function serializeUploadedFile(file: unknown) {
  if (!file || typeof file !== "object") return null;
  const record = file as Record<string, any>;
  const storagePath = record.storage_path;
  let publicUrl = record.publicUrl || record.public_url || record.url || "";

  if (!publicUrl && storagePath && record.file_type) {
    publicUrl = supabaseAdmin.storage.from(bucketFor(record.file_type)).getPublicUrl(storagePath).data.publicUrl;
  }

  return {
    ...record,
    fileId: record.id,
    file_id: record.id,
    fileType: record.file_type,
    file_type: record.file_type,
    fileName: record.original_filename,
    file_name: record.original_filename,
    originalFilename: record.original_filename,
    original_filename: record.original_filename,
    mimeType: record.mime_type,
    mime_type: record.mime_type,
    storagePath,
    storage_path: storagePath,
    entityType: record.linked_entity_type,
    entity_type: record.linked_entity_type,
    linkedEntityType: record.linked_entity_type,
    linked_entity_type: record.linked_entity_type,
    entityId: record.linked_entity_id,
    entity_id: record.linked_entity_id,
    linkedEntityId: record.linked_entity_id,
    linked_entity_id: record.linked_entity_id,
    metadata: record.metadata ?? null,
    uploadedAt: record.uploaded_at,
    uploaded_at: record.uploaded_at,
    url: publicUrl,
    publicUrl,
    public_url: publicUrl,
  };
}

function serializeProduct(product: Record<string, any> | null | undefined): Record<string, any> | null {
  if (!product) return null;
  return {
    ...product,
    productName: product.product_name,
    product_name: product.product_name,
    barcode: product.barcode ?? null,
    defaultFnsku: product.default_fnsku,
    default_fnsku: product.default_fnsku,
    needsBundling: product.needs_bundling,
    needs_bundling: product.needs_bundling,
    bundleSize: product.bundle_size,
    bundle_size: product.bundle_size,
  };
}

function getBundleSize(item: Record<string, any>) {
  const productBundleSize = item.products?.bundle_size;
  const value = item.bundle_size ?? productBundleSize ?? 1;
  const bundleSize = Number(value || 1);
  return Number.isFinite(bundleSize) && bundleSize > 0 ? bundleSize : 1;
}

function serializeLineItem(item: Record<string, any>, index: number) {
  const product = serializeProduct(item.products);
  const labelFile = serializeUploadedFile(item.uploaded_files);
  const bundleSize = getBundleSize(item);
  const needsBundling = Boolean(item.needs_bundling ?? item.products?.needs_bundling ?? bundleSize > 1);
  const displayOrder = item.display_order ?? index;
  const services = safeJsonArray(item.services_selected);
  const serviceStatus = safeJsonObject(item.service_status);
  const customServices = safeJsonArray(item.custom_services);
  const productName = item.product_name ?? product?.product_name ?? "";

  return {
    ...item,
    products: product,
    product,
    productId: item.product_id,
    product_id: item.product_id,
    productName,
    product_name: productName,
    sku: product?.sku ?? "",
    barcode: item.barcode ?? product?.barcode ?? null,
    fnskuLabel: item.fnsku,
    fnsku_label: item.fnsku,
    expectedQty: item.qty_expected,
    expected_qty: item.qty_expected,
    qtyExpected: item.qty_expected,
    qty_expected: item.qty_expected,
    receivedQty: item.qty_received,
    received_qty: item.qty_received,
    qtyReceived: item.qty_received,
    qty_received: item.qty_received,
    dispatchQty: item.dispatch_qty,
    dispatch_qty: item.dispatch_qty,
    needsBundling,
    needs_bundling: needsBundling,
    bundleSize,
    bundle_size: bundleSize,
    displayOrder,
    display_order: displayOrder,
    itemIndex: displayOrder,
    item_index: displayOrder,
    lineItemIndex: displayOrder,
    line_item_index: displayOrder,
    services,
    servicesSelected: services,
    services_selected: services,
    serviceStatus,
    service_status: serviceStatus,
    customServices,
    custom_services: customServices,
    discrepancyFlag: item.qty_discrepancy_flag,
    discrepancy_flag: item.qty_discrepancy_flag,
    qtyDiscrepancyFlag: item.qty_discrepancy_flag,
    qty_discrepancy_flag: item.qty_discrepancy_flag,
    discrepancyNotes: item.discrepancy_notes,
    discrepancy_notes: item.discrepancy_notes,
    fnskuLabelFileId: item.fnsku_label_file_id,
    fnsku_label_file_id: item.fnsku_label_file_id,
    fnskuLabelFile: labelFile,
    fnsku_label_file: labelFile,
    uploaded_files: labelFile,
  };
}

function sortLineItems<T extends { display_order: number | null; created_at: Date }>(items: T[]) {
  return [...items].sort((left, right) => {
    const leftOrder = left.display_order ?? Number.MAX_SAFE_INTEGER;
    const rightOrder = right.display_order ?? Number.MAX_SAFE_INTEGER;
    if (leftOrder !== rightOrder) return leftOrder - rightOrder;
    return new Date(left.created_at).getTime() - new Date(right.created_at).getTime();
  });
}

function boxScope(box: Record<string, any>) {
  return box.sub_shipment_id ? "sub_shipment" : "parent_shipment";
}

function serializeOutboundBox(box: Record<string, any>, context: { subShipmentReference?: string | null } = {}): Record<string, any> {
  const labelFile = serializeUploadedFile(box.uploaded_files);
  const subShipmentReference = box.sub_shipments?.reference ?? context.subShipmentReference ?? null;
  const palletChildren = (box.pallet_children ?? []).map((child: Record<string, any>) =>
    serializeOutboundBox(child, { subShipmentReference }),
  );
  const isPallet = box.box_type === "pallet";
  const insidePallet = Boolean(box.pallet_id);
  const canDispatchDirectly = !insidePallet && (isPallet || Boolean(box.fba_shipping_label_file_id));
  const palletNumber = box.pallet_number ?? null;
  return {
    ...box,
    ...boxNumberResponseFields(box),
    palletNumber,
    pallet_number: palletNumber,
    parentPalletNumber: box.pallet?.pallet_number ?? null,
    parent_pallet_number: box.pallet?.pallet_number ?? null,
    subShipmentId: box.sub_shipment_id,
    sub_shipment_id: box.sub_shipment_id,
    subShipmentReference,
    sub_shipment_reference: subShipmentReference,
    scope: boxScope(box),
    palletId: box.pallet_id,
    pallet_id: box.pallet_id,
    parentPallet: box.pallet ?? null,
    parent_pallet: box.pallet ?? null,
    palletChildren,
    pallet_children: palletChildren,
    childBoxes: palletChildren,
    child_boxes: palletChildren,
    isPallet,
    is_pallet: isPallet,
    insidePallet,
    inside_pallet: insidePallet,
    canDispatchDirectly,
    can_dispatch_directly: canDispatchDirectly,
    isDispatchable: !insidePallet,
    is_dispatchable: !insidePallet,
    fbaShippingLabelFileId: box.fba_shipping_label_file_id,
    fba_shipping_label_file_id: box.fba_shipping_label_file_id,
    fbaShippingLabelFile: labelFile,
    fba_shipping_label_file: labelFile,
    uploaded_files: labelFile,
  };
}

function serializeSubShipment(subShipment: Record<string, any>) {
  const boxes: Record<string, any>[] = (subShipment.outbound_boxes ?? []).map((box: Record<string, any>) =>
    serializeOutboundBox(box, { subShipmentReference: subShipment.reference }),
  );
  const dispatchableBoxes = boxes.filter((box) => !box.pallet_id);
  return {
    ...subShipment,
    ...publicSubShipmentStatusFields(subShipment.status),
    sequenceNo: subShipment.sequence_no,
    sequence_no: subShipment.sequence_no,
    parentShipmentId: subShipment.parent_shipment_id,
    parent_shipment_id: subShipment.parent_shipment_id,
    dispatchedAt: subShipment.dispatched_at,
    dispatched_at: subShipment.dispatched_at,
    completedAt: subShipment.completed_at,
    completed_at: subShipment.completed_at,
    items: (subShipment.sub_shipment_items ?? []).map((item: Record<string, any>) => ({
      ...item,
      shipmentLineItem: item.shipment_line_items
        ? serializeLineItem(item.shipment_line_items, item.shipment_line_items.display_order ?? 0)
        : null,
      shipment_line_items: item.shipment_line_items
        ? serializeLineItem(item.shipment_line_items, item.shipment_line_items.display_order ?? 0)
        : null,
      quantity: item.quantity,
    })),
    sub_shipment_items: subShipment.sub_shipment_items ?? [],
    boxes,
    outbound_boxes: boxes,
    dispatchableBoxes,
    dispatchable_boxes: dispatchableBoxes,
    pallets: boxes.filter((box: Record<string, any>) => box.box_type === "pallet"),
    looseBoxes: boxes.filter((box: Record<string, any>) => box.box_type === "box" && !box.pallet_id),
    loose_boxes: boxes.filter((box: Record<string, any>) => box.box_type === "box" && !box.pallet_id),
  };
}

// `?view=light`: header + quantities + services, for pages that list shipments without opening them.
export const shipmentLightSelect = {
  id: true,
  reference: true,
  status: true,
  client_id: true,
  assigned_to: true,
  client_notes: true,
  expected_arrival_date: true,
  actual_arrival_date: true,
  dispatched_date: true,
  completed_date: true,
  submitted_at: true,
  created_at: true,
  updated_at: true,
  clients: { select: { id: true, company_name: true, email: true, status: true } },
  shipment_line_items: {
    select: {
      id: true,
      product_name: true,
      fnsku: true,
      qty_expected: true,
      qty_received: true,
      dispatch_qty: true,
      services_selected: true,
      display_order: true,
      created_at: true,
      products: { select: { sku: true, product_name: true } },
    },
  },
} satisfies Prisma.shipmentsSelect;

// `?view=light&services=1`: the same, with each shipment's service tasks included.
export const shipmentLightWithServicesSelect = {
  ...shipmentLightSelect,
  shipment_line_items: {
    select: { ...shipmentLightSelect.shipment_line_items.select, ...serviceTaskItemSelect },
  },
} satisfies Prisma.shipmentsSelect;

export function serializeLightShipmentWithServices(
  shipment: Prisma.shipmentsGetPayload<{ select: typeof shipmentLightWithServicesSelect }>,
) {
  return { ...serializeLightShipment(shipment), serviceTasks: buildServiceTasks(shipment) };
}

export function serializeLightShipment(shipment: Prisma.shipmentsGetPayload<{ select: typeof shipmentLightSelect }>) {
  const { shipment_line_items, ...header } = shipment;
  const lineItems = sortLineItems(shipment_line_items).map((item) => ({
    id: item.id,
    sku: item.products?.sku ?? "",
    productName: item.product_name ?? item.products?.product_name ?? "",
    fnsku: item.fnsku,
    expectedQty: item.qty_expected,
    receivedQty: item.qty_received,
    dispatchQty: item.dispatch_qty,
    services: safeJsonArray(item.services_selected),
  }));
  const units = lineItems.reduce((sum, item) => sum + Number(item.expectedQty || 0), 0);
  return {
    ...header,
    clientId: header.client_id,
    clientName: header.clients?.company_name,
    client: header.clients,
    expectedArrivalDate: header.expected_arrival_date,
    actualArrivalDate: header.actual_arrival_date,
    createdAt: header.created_at,
    updatedAt: header.updated_at,
    items: lineItems,
    lineItems,
    shipment_line_items: lineItems,
    units,
    totalExpectedQty: units,
  };
}

export function serializeShipment(shipment: ShipmentContractPayload) {
  const lineItems = sortLineItems(shipment.shipment_line_items).map(serializeLineItem);
  const boxes: Record<string, any>[] = (shipment.outbound_boxes ?? []).map((box) => serializeOutboundBox(box));
  const dispatchableBoxes = boxes.filter((box) => !box.pallet_id);
  const subShipments = (shipment.sub_shipments ?? []).map(serializeSubShipment);
  const discrepancies = lineItems.filter((item) => item.qty_discrepancy_flag);
  const totalExpectedQty = lineItems.reduce((sum, item) => sum + Number(item.qty_expected || 0), 0);
  const totalReceivedQty = lineItems.reduce((sum, item) => sum + Number(item.qty_received || 0), 0);

  return {
    ...shipment,
    client: shipment.clients,
    clients: shipment.clients,
    clientId: shipment.client_id,
    client_id: shipment.client_id,
    clientName: shipment.clients?.company_name,
    client_name: shipment.clients?.company_name,
    expectedArrivalDate: shipment.expected_arrival_date,
    expected_arrival_date: shipment.expected_arrival_date,
    actualArrivalDate: shipment.actual_arrival_date,
    actual_arrival_date: shipment.actual_arrival_date,
    dispatchedDate: shipment.dispatched_date,
    dispatched_date: shipment.dispatched_date,
    completedDate: shipment.completed_date,
    completed_date: shipment.completed_date,
    notes: shipment.client_notes,
    clientNotes: shipment.client_notes,
    client_notes: shipment.client_notes,
    draftPayload: shipment.draft_payload,
    draft_payload: shipment.draft_payload,
    draftSavedAt: shipment.draft_saved_at,
    draft_saved_at: shipment.draft_saved_at,
    assignedTo: shipment.assigned_to,
    assigned_to: shipment.assigned_to,
    submittedAt: shipment.submitted_at,
    submitted_at: shipment.submitted_at,
    createdAt: shipment.created_at,
    created_at: shipment.created_at,
    updatedAt: shipment.updated_at,
    updated_at: shipment.updated_at,
    shipment_line_items: lineItems,
    lineItems,
    line_items: lineItems,
    items: lineItems,
    outbound_boxes: boxes,
    boxes,
    dispatchableBoxes,
    dispatchable_boxes: dispatchableBoxes,
    pallets: boxes.filter((box) => box.box_type === "pallet"),
    looseBoxes: boxes.filter((box) => box.box_type === "box" && !box.pallet_id),
    loose_boxes: boxes.filter((box) => box.box_type === "box" && !box.pallet_id),
    sub_shipments: subShipments,
    subShipments,
    discrepancies,
    totalExpectedQty,
    total_expected_qty: totalExpectedQty,
    totalReceivedQty,
    total_received_qty: totalReceivedQty,
    units: totalExpectedQty,
  };
}
