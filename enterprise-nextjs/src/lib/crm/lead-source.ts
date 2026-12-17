// Client-safe lead source vocabulary. `Lead.source` is the structured `LeadSource` enum; these are its display names.
// The three business websites are always shown by their own business name, never as "Website" / "Web portal".

export const WEBSITE_SOURCES = ["COACHINGPROMO", "PRINTKEE", "GIFTAGURU"] as const;
export type WebsiteSource = (typeof WEBSITE_SOURCES)[number];

/** Pseudo filter value: every lead whose source is not one of the three business websites. */
export const OTHER_SOURCE = "OTHER";

export const LEAD_SOURCE_LABELS: Record<string, string> = {
  COACHINGPROMO: "CoachingPromo",
  PRINTKEE: "Printkee",
  GIFTAGURU: "Giftaguru",
  MANUAL: "Manual entry",
  IMPORT: "File import",
  INDIAMART: "IndiaMART",
  TRADEINDIA: "TradeIndia",
  // Migrated from the old CRM, which never recorded which website sent the enquiry. Kept as-is (not guessed).
  WEBHOOK: "Unknown website (migrated)",
  LEGACY: "Legacy",
};

export const sourceLabel = (source: string | null | undefined): string =>
  source ? (LEAD_SOURCE_LABELS[source] ?? source) : "Unknown";

export const isWebsiteSource = (source: string | null | undefined): source is WebsiteSource =>
  !!source && (WEBSITE_SOURCES as readonly string[]).includes(source);

/** Source filter options for lead lists (absent = All sources). */
export const SOURCE_FILTER_OPTIONS: { value: string; label: string }[] = [
  ...WEBSITE_SOURCES.map((s) => ({ value: s, label: LEAD_SOURCE_LABELS[s]! })),
  { value: OTHER_SOURCE, label: "Other / Unknown" },
];
export const SOURCE_FILTER_VALUES: readonly string[] = SOURCE_FILTER_OPTIONS.map((o) => o.value);
