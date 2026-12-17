# MF Global Enterprise CRM

Next.js CRM and public website, backed by Supabase (PostgreSQL, Auth, Storage) through Prisma. This project is self-contained: it has no dependency on the retired MERN app or its MongoDB database.

## Local setup

1. Use Node.js 22.12 or newer.
2. Copy `.env.example` to `.env.local` and provide a development Supabase project.
3. Run `npm install`, `npx prisma generate`, and `npm run dev`.
4. Create migrations against a non-production database with `npx prisma migrate dev --name <name>`.

## Product images

`npm run upload:product-images` (dry run) and `npm run upload:product-images -- --apply` upload product images to the `product-images` Supabase bucket and rewrite each product's image path. Files are read from `migration-data/uploads/products` (gitignored) or from `PRODUCT_IMAGES_DIR`. Writing to a Supabase database requires `ALLOW_PRODUCTION_WRITE=I_HAVE_WRITTEN_APPROVAL`.
