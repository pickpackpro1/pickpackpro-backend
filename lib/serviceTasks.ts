import { Prisma } from "@prisma/client";

export const serviceTaskItemSelect = {
  id: true,
  product_name: true,
  services_selected: true,
  service_status: true,
  products: {
    select: {
      id: true,
      sku: true,
      product_name: true,
      default_fnsku: true,
      barcode: true,
    },
  },
} satisfies Prisma.shipment_line_itemsSelect;

type ServiceTaskItem = Prisma.shipment_line_itemsGetPayload<{ select: typeof serviceTaskItemSelect }>;

function asStringArray(value: unknown) {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
}

function asObject(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function buildServiceTasks(shipment: { id: string; reference: string; shipment_line_items: ServiceTaskItem[] }) {
  return shipment.shipment_line_items.flatMap((item) => {
    const selected = asStringArray(item.services_selected);
    const statuses = asObject(item.service_status);
    const productName = item.product_name ?? item.products.product_name;

    return selected.map((service) => {
      const status = String(statuses[service] ?? "PENDING");
      const unitsDone = Number(statuses[`${service}:unitsDone`] ?? 0);

      return {
        id: `${item.id}:${service}`,
        taskId: `${item.id}:${service}`,
        task_id: `${item.id}:${service}`,
        shipmentId: shipment.id,
        shipment_id: shipment.id,
        shipmentReference: shipment.reference,
        shipment_reference: shipment.reference,
        shipmentItemId: item.id,
        shipment_item_id: item.id,
        lineItemId: item.id,
        line_item_id: item.id,
        serviceType: service,
        service_type: service,
        status,
        unitsDone,
        units_done: unitsDone,
        product: item.products,
        products: item.products,
        productSku: item.products.sku,
        product_sku: item.products.sku,
        productName,
        product_name: productName,
      };
    });
  });
}
