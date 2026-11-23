import type { CompanyProfile } from "./model";

/**
 * Contact details the existing (MERN) quotation PDF printed — frontend/src/utils/generateQuotationPDF.jsx.
 * CompanySettings has no phone/email/website columns, so these remain the source unless overridden by
 * QUOTATION_COMPANY_PHONE / QUOTATION_COMPANY_EMAIL / QUOTATION_COMPANY_WEBSITE / QUOTATION_COMPANY_ADDRESS.
 */
export const LEGACY_QUOTATION_CONTACT = {
  name: "MF Global Services",
  phone: "1147563596",
  email: "mfglobalservices18@gmail.com",
  website: "www.mfglobalservices.com",
  address: "F-901, Okhla Industrial Area Phase 1, New Delhi, 110025",
} as const;

type Settings = { companyName?: string | null; address?: string | null; gst?: string | null; pan?: string | null } | null | undefined;
type Env = Record<string, string | undefined>;

const pick = (...v: (string | null | undefined)[]) => v.map((s) => (s ?? "").trim()).find(Boolean) ?? "";

/** CompanySettings first (the admin-managed record), then explicit env configuration, then the legacy quotation values. */
export function companyProfile(settings: Settings, env: Env = process.env): CompanyProfile {
  return {
    name: pick(settings?.companyName, LEGACY_QUOTATION_CONTACT.name),
    address: pick(settings?.address, env.QUOTATION_COMPANY_ADDRESS, LEGACY_QUOTATION_CONTACT.address),
    phone: pick(env.QUOTATION_COMPANY_PHONE, LEGACY_QUOTATION_CONTACT.phone),
    email: pick(env.QUOTATION_COMPANY_EMAIL, LEGACY_QUOTATION_CONTACT.email),
    website: pick(env.QUOTATION_COMPANY_WEBSITE, LEGACY_QUOTATION_CONTACT.website),
    gstin: pick(settings?.gst).toUpperCase(),
    pan: pick(settings?.pan).toUpperCase(),
  };
}
