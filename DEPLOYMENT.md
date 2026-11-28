# Vercel + Supabase setup

## Database choice

Use Supabase Postgres for the shared document state and edit history. Vercel serverless functions do not provide durable local storage, and an in-process WebSocket/presence server will not reliably span Vercel instances. Supabase Realtime supplies cross-browser change events and presence; the database keeps edits and history after sessions end.

The schema stores sparse field overrides rather than duplicating the source HTML's 19 page images and 300 default field definitions. `field_edits` holds the latest value for each changed field, while `edit_history` preserves every saved revision. The SQL RPC writes both atomically and assigns monotonic per-field revision numbers.

## Configure Supabase

1. Create a Supabase project and open **SQL Editor**.
2. Run `supabase/migrations/202611280001_collaboration.sql`.
3. Copy the project URL, anon key, and service role key from **Project Settings → API** into `.env.local` using `.env.example` as the template. Keep `SUPABASE_SERVICE_ROLE_KEY` server-only; do not add the `NEXT_PUBLIC_` prefix.
4. In **Database → Replication**, verify `field_edits` is included in the `supabase_realtime` publication (the migration adds it).
5. For durable user authentication, create six Supabase Auth users and add their UUIDs to `team_members` with the corresponding display names. The present name-picker/API MVP accepts a selected name; it does not verify a password. Until the login UI uses Supabase Auth and the API verifies the session, a visitor can impersonate a displayed name. The current RLS policy permits anonymous reads of shared edits for this name-picker MVP. Tighten it before using this for confidential documents or unrestricted public deployment.

## Deploy to Vercel

1. Import this repository in Vercel and select the Next.js framework preset.
2. Add `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` in Vercel project Environment Variables for Production (and Preview if needed).
3. Deploy. Add the Vercel deployment URL to Supabase Auth's Site URL and allowed redirect URLs after auth is enabled.
4. Redeploy after changing environment variables.

When Supabase variables are absent, the changes endpoint reports `configured: false` / returns HTTP 503 for writes. Local-only edit behavior can still be used by the frontend if implemented.

For local development with `npm run dev` and no Supabase variables, the development server also holds temporary presence in memory. Separate browser profiles, including incognito windows, can see who is online and which field they are editing while connected to that same server. This local presence disappears when the server restarts, and edits remain in each browser's local storage; they are not shared. The local presence endpoint is disabled in production, including on Vercel. Configure Supabase for shared edits and presence across devices.

## API contract

- `GET /api/changes` → `{ changes: [...] }`
- `GET /api/changes?since=<ISO timestamp>` → changes with a later `updated_at`
- `POST /api/changes` body: `{ "fieldId": "b2-2-manual-281", "value": "...", "fontSize": 10, "editor": "Doanh" }` → `{ change: {...} }`
- The server uses the service-role key only inside the route and calls `save_field_edit`, which validates field/value/font/name and writes the current state plus audit row in one transaction.
- Subscribe the browser Supabase client to Postgres changes on `public.field_edits` for near-instant updates. Use a Supabase Realtime Presence channel (for example `change-plan`) with `{ name, fieldId, pageId }` as the tracked payload to show who is online and editing. Presence is transient; use `edit_history` for the permanent record.
