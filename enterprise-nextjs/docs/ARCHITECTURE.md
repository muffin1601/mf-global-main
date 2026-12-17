# Enterprise architecture

Next.js App Router owns public SSR, protected CRM pages and route handlers. UI code calls server actions/handlers; those call domain services; services authorize the current Supabase identity and query through Prisma. PostgreSQL is the system of record. Supabase clients are limited to authentication and object storage.

Runtime database traffic uses the Supabase transaction pooler through `DATABASE_URL`. Prisma Migrate uses `DIRECT_URL`. User-specific CRM pages are dynamic and never publicly cached. Mutations must invalidate affected dashboard/list paths. Storage separates public marketing/product media from private resumes/vendor documents.

Rollback is a Vercel alias reversal to the previous deployment; PostgreSQL is retained for forensic reconciliation.
