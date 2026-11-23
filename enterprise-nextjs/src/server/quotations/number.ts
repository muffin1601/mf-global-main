/** Display number of a quotation: prefix + sequence, e.g. "MF/Q/25-26/123". Pure, so the PDF layout can use it. */
export const quotationNumber = (invoiceDetails: Record<string, unknown>) =>
  `${String(invoiceDetails.prefix ?? "")}${String(invoiceDetails.number ?? "")}`;
