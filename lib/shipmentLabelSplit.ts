import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { ApiError } from "@/lib/apiResponse";
import { buildPdfFromPages, labelsAreIdentical, loadPdf, pageSequenceForQuantity, scanFnskuPages } from "@/lib/fnskuPdfSplit";
import { prisma } from "@/lib/prisma";
import { bucketFor, supabaseAdmin } from "@/lib/supabase";

type Actor = { userId: string; email: string; role: string };

export type ShipmentLabelSplitResult = {
  sourceFileId: string;
  totalPages: number;
  fnskusInPdf: number;
  split: Array<{ lineItemId: string; sku: string; fnsku: string; labels: number; fileId: string }>;
  skipped: Array<{ lineItemId: string; sku: string; fnsku: string; reason: string }>;
  notInShipment: string[];
  pagesWithoutFnsku: number;
  multiLabelPages: number;
};

function safeFilePart(value: string) {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 60) || "label";
}

function publicUrlFor(file: { file_type: string; storage_path: string }) {
  return supabaseAdmin.storage.from(bucketFor(file.file_type)).getPublicUrl(file.storage_path).data.publicUrl;
}

type LabelFile = { id: string; file_type: string; storage_path: string; mime_type: string; original_filename: string };

function isPdfFile(file: LabelFile) {
  return file.mime_type === "application/pdf" || file.original_filename.toLowerCase().endsWith(".pdf");
}

async function readLabelPdf(file: LabelFile) {
  const download = await supabaseAdmin.storage.from(bucketFor(file.file_type)).download(file.storage_path);
  if (download.error || !download.data) {
    throw new ApiError(`Could not download the label file: ${download.error?.message ?? "empty file"}`, 502);
  }
  const bytes = new Uint8Array(await download.data.arrayBuffer());
  return { file, bytes, scan: await scanFnskuPages(bytes) };
}

export type IsolatedLabelResult = {
  url: string;
  /** How many labels the prepared file holds — what will actually print */
  pages: number;
  /** True when the file now holds only this product's labels */
  isolated: boolean;
  /** True when no new file had to be made (it was already just this product) */
  alreadyIsolated: boolean;
  fnsku: string;
  /** How many labels the client's file actually supplied for this product */
  suppliedLabels?: number;
  /** How many extra copies were made to cover the shipment quantity */
  copiesAdded?: number;
  warning?: string;
};

// Printing must never open the client's whole multi-product PDF. Before a label is printed we pull
// out just this line's own FNSKU pages, so staff get that product's labels and nothing else —
// whether or not anyone ran "Split label PDF" on the shipment first.
//
// Clients often send fewer labels than units (4 labels for 20 units). Plain FNSKU labels are the
// same barcode repeated, so the missing ones are copied to cover the shipment quantity. Serialised
// labels (Amazon Transparency, a different code per unit) are never copied.
export async function isolateLineItemLabel(input: {
  lineItemId: string;
  actor: Actor;
  quantity?: number;
}): Promise<IsolatedLabelResult> {
  const item = await prisma.shipment_line_items.findUnique({
    where: { id: input.lineItemId },
    include: {
      products: { select: { sku: true } },
      uploaded_files: true,
      shipments: { select: { client_id: true } },
    },
  });
  if (!item) throw new ApiError("Shipment line item not found", 404);

  const fnsku = item.fnsku.trim().toUpperCase();
  const own = item.uploaded_files;
  if (own && !isPdfFile(own)) {
    // Image/CSV labels are a single label already — nothing to pull apart.
    return { url: publicUrlFor(own), pages: 1, isolated: true, alreadyIsolated: true, fnsku };
  }

  // The line's own file first; if it has none, or this product isn't in it, look through the other
  // label PDFs on the shipment — clients often upload one file for every product against one line.
  let found = own ? await readLabelPdf(own) : null;
  // A file we cut down earlier can hold fewer labels than are wanted now — go back to what the client sent.
  const originalId = (own?.metadata as { splitFromFileId?: string } | null | undefined)?.splitFromFileId;
  if (originalId && input.quantity && input.quantity > (found?.scan.pagesByFnsku[fnsku]?.length ?? 0)) {
    const original = await prisma.uploaded_files.findUnique({ where: { id: originalId } });
    if (original && isPdfFile(original)) {
      const read = await readLabelPdf(original);
      if (read.scan.pagesByFnsku[fnsku]) found = read;
    }
  }
  if (!found?.scan.pagesByFnsku[fnsku]) {
    const lineIds = await prisma.shipment_line_items.findMany({ where: { shipment_id: item.shipment_id }, select: { id: true } });
    const others = await prisma.uploaded_files.findMany({
      where: {
        client_id: item.shipments.client_id,
        file_type: "fnsku_label",
        linked_entity_id: { in: [item.shipment_id, ...lineIds.map((line) => line.id)] },
        ...(own ? { id: { not: own.id } } : {}),
      },
      orderBy: { uploaded_at: "desc" },
    });
    // Originals only (not files we split out ourselves), biggest first: that's the all-products file.
    const candidates = others
      .filter((file) => isPdfFile(file) && !(file.metadata as { splitFromFileId?: string } | null)?.splitFromFileId)
      .sort((a, b) => b.file_size_bytes - a.file_size_bytes);
    for (const candidate of candidates) {
      const read = await readLabelPdf(candidate);
      if (read.scan.pagesByFnsku[fnsku]) {
        found = read;
        break;
      }
    }
  }
  if (!found) {
    throw new ApiError(`No label file on this shipment contains ${fnsku}. Upload the FNSKU labels, then scan again.`, 422, {
      code: "NO_LABEL_FILE",
    });
  }

  const { file: source, bytes: pdfBytes, scan } = found;
  const bucket = bucketFor(source.file_type);
  const pages = scan.pagesByFnsku[fnsku];

  // How many labels this product actually needs.
  const shipmentQty = item.dispatch_qty ?? item.qty_received ?? item.qty_expected ?? 0;
  const wanted = Math.max(0, Math.trunc(input.quantity ?? shipmentQty)) || pages?.length || 0;

  // Already exactly this product, in the right number — nothing to redo.
  if (
    pages?.length &&
    pages.length === scan.totalPages &&
    Object.keys(scan.pagesByFnsku).length === 1 &&
    pages.length === wanted
  ) {
    return { url: publicUrlFor(source), pages: pages.length, isolated: true, alreadyIsolated: true, fnsku, suppliedLabels: pages.length };
  }
  // Never block printing: fall back to the whole file and say why.
  if (!pages?.length) {
    return {
      url: publicUrlFor(source),
      pages: scan.totalPages,
      isolated: false,
      alreadyIsolated: false,
      fnsku,
      warning: `${fnsku} was not found in this label file, so the whole file is shown.`,
    };
  }
  if (scan.multiLabelPages.some((page) => pages.includes(page))) {
    return {
      url: publicUrlFor(source),
      pages: scan.totalPages,
      isolated: false,
      alreadyIsolated: false,
      fnsku,
      warning: "These labels are laid out several per page, so the whole file is shown. Ask the client for one label per page.",
    };
  }

  // Top up to the shipment quantity when the client sent fewer labels than units — but only when
  // every supplied label is the same barcode. Different codes mean serialised labels: never copy those.
  const identical = labelsAreIdentical(scan, pages);
  const canTopUp = identical && wanted > pages.length;
  const printSequence = canTopUp || wanted < pages.length ? pageSequenceForQuantity(pages, wanted) : pages;
  const copiesAdded = Math.max(0, printSequence.length - pages.length);
  const shortWarning =
    !identical && wanted > pages.length
      ? `This product's labels are all different (serialised), so they can't be copied. The file has ${pages.length} for ${wanted} units — ask the client for the rest.`
      : undefined;

  const labelBytes = await buildPdfFromPages(await loadPdf(pdfBytes), printSequence);
  const fileName = `${safeFilePart(item.products.sku || fnsku)}-${fnsku}-${printSequence.length}-labels.pdf`;
  const storagePath = `item/${item.id}/fnsku_label/${Date.now()}-${fileName}`;
  const upload = await supabaseAdmin.storage
    .from(bucket)
    .upload(storagePath, labelBytes, { contentType: "application/pdf", upsert: false });
  if (upload.error) throw new ApiError(`Could not save the isolated label: ${upload.error.message}`, 502);

  const record = await prisma.uploaded_files.create({
    data: {
      uploader_user_id: input.actor.userId,
      client_id: item.shipments.client_id,
      file_type: "fnsku_label",
      original_filename: fileName,
      storage_path: storagePath,
      file_size_bytes: labelBytes.byteLength,
      mime_type: "application/pdf",
      linked_entity_type: "item",
      linked_entity_id: item.id,
      metadata: {
        splitFromFileId: source.id,
        fnsku,
        sku: item.products.sku,
        pages,
        labelCount: printSequence.length,
        suppliedLabels: pages.length,
        copiesAdded,
      },
    },
  });
  await prisma.shipment_line_items.update({
    where: { id: item.id },
    data: { fnsku_label_file_id: record.id, updated_at: new Date() },
  });

  return {
    url: publicUrlFor(record),
    pages: printSequence.length,
    isolated: true,
    alreadyIsolated: false,
    fnsku,
    suppliedLabels: pages.length,
    copiesAdded,
    warning: shortWarning,
  };
}

// Splits one multi-product FNSKU label PDF into a label file per shipment line, matched by the FNSKU text on each page.
// Files are uploaded several at a time (failures are reported per line), then every line is linked to its file at once.
const LABEL_UPLOADS_AT_ONCE = 8;

export async function splitShipmentLabelPdf(input: {
  shipmentId: string;
  fileId: string;
  overwrite?: boolean;
  actor: Actor;
}): Promise<ShipmentLabelSplitResult> {
  const shipment = await prisma.shipments.findFirst({
    where: { id: input.shipmentId, soft_deleted_at: null },
    select: {
      id: true,
      client_id: true,
      shipment_line_items: {
        select: { id: true, fnsku: true, fnsku_label_file_id: true, products: { select: { sku: true } } },
        orderBy: [{ display_order: "asc" }, { created_at: "asc" }],
      },
    },
  });
  if (!shipment) throw new ApiError("Shipment not found", 404);

  const source = await prisma.uploaded_files.findUnique({ where: { id: input.fileId } });
  if (!source) throw new ApiError("Label file not found", 404);
  if (source.file_type !== "fnsku_label") throw new ApiError("Only FNSKU label files can be split", 422);
  if (source.client_id !== shipment.client_id) throw new ApiError("This label file belongs to a different client", 422);
  const isPdf = source.mime_type === "application/pdf" || source.original_filename.toLowerCase().endsWith(".pdf");
  if (!isPdf) throw new ApiError("Only PDF label files can be split", 422);

  const bucket = bucketFor(source.file_type);
  const download = await supabaseAdmin.storage.from(bucket).download(source.storage_path);
  if (download.error || !download.data) {
    throw new ApiError(`Could not download the label file: ${download.error?.message ?? "empty file"}`, 502);
  }
  const pdfBytes = new Uint8Array(await download.data.arrayBuffer());

  const scan = await scanFnskuPages(pdfBytes);
  if (Object.keys(scan.pagesByFnsku).length === 0) {
    throw new ApiError(
      "No FNSKU codes could be read in this PDF (it may be a scanned image). Open it and print the pages by hand.",
      422,
      { code: "NO_FNSKU_TEXT", totalPages: scan.totalPages },
    );
  }

  const multiLabelPages = new Set(scan.multiLabelPages);
  const pdf = await loadPdf(pdfBytes);
  const shipmentFnskus = new Set<string>();
  const split: ShipmentLabelSplitResult["split"] = [];
  const skipped: ShipmentLabelSplitResult["skipped"] = [];
  const toUpload: Array<{ itemId: string; sku: string; fnsku: string; pages: number[] }> = [];

  for (const item of shipment.shipment_line_items) {
    const fnsku = item.fnsku.trim().toUpperCase();
    const sku = item.products.sku;
    shipmentFnskus.add(fnsku);
    const pages = scan.pagesByFnsku[fnsku];

    if (!pages?.length) {
      skipped.push({ lineItemId: item.id, sku, fnsku, reason: "FNSKU not found in this PDF" });
      continue;
    }
    if (pages.some((page) => multiLabelPages.has(page))) {
      skipped.push({ lineItemId: item.id, sku, fnsku, reason: "Labels are laid out as a sheet; re-download one label per page" });
      continue;
    }
    const hasOtherLabel = item.fnsku_label_file_id && item.fnsku_label_file_id !== source.id;
    if (hasOtherLabel && !input.overwrite) {
      skipped.push({ lineItemId: item.id, sku, fnsku, reason: "Already has its own label file" });
      continue;
    }

    toUpload.push({ itemId: item.id, sku, fnsku, pages });
  }

  const saved: Array<{ fileId: string; storagePath: string; fileName: string; size: number; line: (typeof toUpload)[number] }> = [];
  for (let start = 0; start < toUpload.length; start += LABEL_UPLOADS_AT_ONCE) {
    const uploads = await Promise.all(
      toUpload.slice(start, start + LABEL_UPLOADS_AT_ONCE).map(async (line) => {
        const fileName = `${safeFilePart(line.sku || line.fnsku)}-${line.fnsku}-${line.pages.length}-labels.pdf`;
        const storagePath = `item/${line.itemId}/fnsku_label/${Date.now()}-${fileName}`;
        try {
          const labelBytes = await buildPdfFromPages(pdf, line.pages);
          const upload = await supabaseAdmin.storage
            .from(bucket)
            .upload(storagePath, labelBytes, { contentType: "application/pdf", upsert: false });
          return { line, fileName, storagePath, size: labelBytes.byteLength, error: upload.error?.message };
        } catch (err) {
          // One damaged page must not stop the other products' labels.
          return { line, fileName, storagePath, size: 0, error: err instanceof Error ? err.message : "unreadable page" };
        }
      }),
    );
    for (const { line, fileName, storagePath, size, error } of uploads) {
      if (error) {
        skipped.push({ lineItemId: line.itemId, sku: line.sku, fnsku: line.fnsku, reason: `Upload failed: ${error}` });
        continue;
      }
      saved.push({ fileId: randomUUID(), storagePath, fileName, size, line });
    }
  }

  if (saved.length) {
    try {
      await prisma.$transaction([
        prisma.uploaded_files.createMany({
          data: saved.map(({ fileId, storagePath, fileName, size, line }) => ({
            id: fileId,
            uploader_user_id: input.actor.userId,
            client_id: shipment.client_id,
            file_type: "fnsku_label" as const,
            original_filename: fileName,
            storage_path: storagePath,
            file_size_bytes: size,
            mime_type: "application/pdf",
            linked_entity_type: "item",
            linked_entity_id: line.itemId,
            metadata: { splitFromFileId: source.id, fnsku: line.fnsku, sku: line.sku, pages: line.pages },
          })),
        }),
        prisma.$executeRaw`
          update shipment_line_items as item
          set fnsku_label_file_id = files.file_id, updated_at = ${new Date()}
          from (values ${Prisma.join(saved.map(({ fileId, line }) => Prisma.sql`(${line.itemId}::uuid, ${fileId}::uuid)`))}) as files(item_id, file_id)
          where item.id = files.item_id
        `,
      ]);
    } catch (err) {
      // Don't leave the uploaded files behind, unless the save went through and only its reply was lost.
      const linked = await prisma.uploaded_files.count({ where: { id: { in: saved.map((file) => file.fileId) } } }).catch(() => null);
      if (linked === 0) await supabaseAdmin.storage.from(bucket).remove(saved.map((file) => file.storagePath));
      throw err;
    }
    for (const { fileId, line } of saved) {
      split.push({ lineItemId: line.itemId, sku: line.sku, fnsku: line.fnsku, labels: line.pages.length, fileId });
    }
  }

  const result: ShipmentLabelSplitResult = {
    sourceFileId: source.id,
    totalPages: scan.totalPages,
    fnskusInPdf: Object.keys(scan.pagesByFnsku).length,
    split,
    skipped,
    notInShipment: Object.keys(scan.pagesByFnsku).filter((code) => !shipmentFnskus.has(code)),
    pagesWithoutFnsku: scan.pagesWithoutFnsku.length,
    multiLabelPages: scan.multiLabelPages.length,
  };

  await prisma.audit_logs.create({
    data: {
      user_id: input.actor.userId,
      user_email: input.actor.email,
      user_role: input.actor.role,
      action: "fnsku_labels.split",
      entity_type: "shipment",
      entity_id: shipment.id,
      after_value: JSON.parse(JSON.stringify(result)),
    },
  });

  return result;
}
