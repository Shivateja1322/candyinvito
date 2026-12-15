# CandyInvito Production Deployment Guide

## Current status

The application code and local build checks are repaired, but this environment cannot perform live verification. Supabase migration execution, Vercel environment configuration, and the real browser workflow remain manual blockers.

Do not report the application as production-ready until all live checks in this guide pass.

## 1. Supabase migration

### Before applying

Create a Supabase database backup or snapshot. The migration is idempotent and does not drop tables or delete records.

The migration changes:

- Optional RSVP and notification columns.
- Public live-invitation RLS.
- `public.is_admin()`.
- Deployment, RSVP, and notification policies.
- Owner deletion access for deployment requests.
- RSVP status constraints.

It does not disable RLS.

### Apply in the Supabase Dashboard

1. Open the Supabase project `ushrpnifluurtqkpcysx`.
2. Open `SQL Editor`.
3. Open [20261214000001_repair_publishing_workflow.sql](supabase/migrations/20261214000001_repair_publishing_workflow.sql).
4. Paste the complete file contents into a new SQL query.
5. Run it once.
6. If the SQL editor reports an already-existing constraint or policy name, re-run only after reviewing the conflict; the migration is written to replace named policies and constraints.

### Required SQL

The complete deployment SQL is [20261214000001_repair_publishing_workflow.sql](supabase/migrations/20261214000001_repair_publishing_workflow.sql).

Before running the migration, explicitly assign real administrator accounts. Replace the placeholder email:

```sql
UPDATE public.users
SET role = 'ADMIN'
WHERE email = 'replace-with-the-real-admin-email';
```

Do not trust a browser-supplied role or email for authorization.

### Post-migration verification

Run these read-only checks:

```sql
SELECT id, email, role, status
FROM public.users
ORDER BY created_at DESC
LIMIT 20;

SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'rsvps'
  AND column_name IN ('email', 'attending', 'guests_count', 'message');

SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'notifications'
  AND column_name = 'link';

SELECT policyname, cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename = 'deployment_requests';

SELECT pg_get_functiondef(p.oid)
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'is_admin';
```

Expected:

- Confirmed admin users have `role = 'ADMIN'`.
- RSVP columns exist.
- `notifications.link` exists.
- Owner and admin deployment-request policies exist.
- `public.is_admin()` checks only `public.users.role = 'ADMIN'`.

## 2. Vercel configuration

### Current project configuration

- Repository: `Shivateja1322/candyinvito`
- Production branch: `main`
- Production domain: `https://candyinvito.vercel.app`
- Framework/build: Vite + TanStack Start + Nitro
- Build command: `npm run build`
- Serverless output: `.vercel/output/functions/__server.func`
- Node runtime: `nodejs22.x`
- The build script runs `scripts/patch-vercel.mjs`, which preserves Node server handling and enables reverse-proxy trust.

There is currently no repository `vercel.json`; Nitro and the build script define the deployment output.

### Vercel Dashboard setup

1. Open the Vercel project serving `candyinvito.vercel.app`.
2. Confirm Git integration is connected to `Shivateja1322/candyinvito`.
3. Confirm `main` is the production branch.
4. Set Framework Preset to Vite or use the repository's detected configuration.
5. Set Build Command to `npm run build`.
6. Set Output Directory according to the Vite/Nitro integration; do not replace the `.vercel/output` build produced by the existing build pipeline.
7. Trigger a production deployment and confirm the build is Ready.

### Required environment variables

Set these for Production and, if desired, Preview:

```text
VITE_SUPABASE_URL=https://ushrpnifluurtqkpcysx.supabase.co
VITE_SUPABASE_ANON_KEY=<Supabase publishable/anon key>
VITE_PUBLIC_SITE_URL=https://candyinvito.vercel.app
PUBLIC_SITE_URL=https://candyinvito.vercel.app
SUPABASE_SERVICE_ROLE_KEY=<Supabase service-role key>
```

Optional:

```text
VERCEL_DEPLOY_HOOK_URL=<Vercel deploy hook URL>
```

Do not add `SUPABASE_SERVICE_ROLE_KEY` or `VERCEL_DEPLOY_HOOK_URL` to any `VITE_*` variable.

### Vercel deploy hook

The implemented deployment architecture is a shared TanStack Start application with dynamic invitation routes at `/i/<slug>`. Invitation content is stored in Supabase; it is not uploaded into a separate Vercel deployment per invitation.

Therefore:

- `SUPABASE_SERVICE_ROLE_KEY` is required for secure server operations and admin user creation.
- `VERCEL_DEPLOY_HOOK_URL` is optional for the dynamic database-backed architecture.
- If a full Vercel build must start when an admin approves, create a Deploy Hook in Vercel and set `VERCEL_DEPLOY_HOOK_URL` server-side. The approval code will trigger it, capture the hook job identifier when available, poll the public route, and only then mark deployment data LIVE and the invitation PUBLISHED.
- If no hook is configured, approval may activate the already-deployed dynamic application. It must still pass public route and Supabase visibility verification before PUBLISHED is saved.

Never mark PUBLISHED before route verification and anonymous database visibility succeed.

## 3. Security checklist

- Publishing server functions require a valid Supabase access token.
- Publishing verifies `invitation.client_id` or an authenticated admin.
- Admin approval/rejection verifies `public.users.role = 'ADMIN'` and/or `public.is_admin()`.
- Public invitation server loading is live-state restricted.
- Draft and local-only drafts are not returned as public invitations.
- The service-role key is used only in server code.
- Vercel deployment secrets are used only in server code.
- The browser uses only the Supabase anon/publishable key.
- Client deletes must remove deployment rows or return an explicit error.
- Deployment failures keep invitations out of PUBLISHED state.
- Deployment request IDs are bound to the matching invitation ID.

## 4. Supabase and Vercel preflight

Run:

```powershell
npm test
npm run build
git diff --check
```

All three passed locally before deployment setup.

Additional external checks:

```text
Vercel project connected to Shivateja1322/candyinvito
Production branch = main
Production domain resolves to candyinvito.vercel.app
Latest commit deployed successfully
Supabase migration applied
Admin role present in public.users
Required environment variables set
```

## 5. Manual end-to-end publishing test

Use separate client and administrator accounts.

### 5.1 Client create and save

1. Sign in as a client.
2. Open `/client/templates`.
3. Select a template.
4. Replace the placeholder couple names.
5. Save the invitation.
6. Confirm the record exists in `public.invitations` with `status = 'Draft'` or `Ready`.

Do not continue if the invitation only exists in browser local storage.

### 5.2 Submit publish request

1. Click Publish in the Builder or dashboard.
2. Confirm duplicate clicks do not create multiple requests.
3. In Supabase, verify one matching row:

```sql
SELECT id, invitation_id, requested_by, status, created_at
FROM public.deployment_requests
WHERE invitation_id = '<invitation-id>'
ORDER BY created_at DESC;
```

Expected: one `PENDING` row for the invitation owner.

### 5.3 Admin approve

1. Sign in as an authorized administrator.
2. Open `/admin/deployments`.
3. Confirm the request and client owner are visible.
4. Choose a duration.
5. Confirm and deploy.

If approval fails, inspect server logs for:

- `Forbidden: Only authorized administrators`
- Missing `SUPABASE_SERVICE_ROLE_KEY`
- `public.is_admin()` false
- Supabase RLS errors
- Vercel hook HTTP errors
- Public route verification failures

### 5.4 Deployment verification

After approval, verify database state:

```sql
SELECT id, invitation_id, status, public_url, expires_at,
       vercel_deployment_id, live_from
FROM public.deployments
WHERE invitation_id = '<invitation-id>'
ORDER BY created_at DESC;

SELECT id, invitation_id, status, expires_at, hosted_at
FROM public.deployment_requests
WHERE invitation_id = '<invitation-id>'
ORDER BY created_at DESC;

SELECT id, slug, couple_names, status
FROM public.invitations
WHERE id = '<invitation-id>';
```

Only these states prove success:

- Deployment `status = 'LIVE'`.
- Request `status = 'HOSTED'`.
- Invitation `status = 'Published'`.
- `public_url` is an HTTPS URL on the configured public domain.

A `DEPLOYMENT_FAILED` result must keep the invitation out of PUBLISHED state.

### 5.5 Public access

1. Copy the URL stored in `public.deployments.public_url`.
2. Open it in an incognito/private browser.
3. Do not sign in.
4. Confirm the correct invitation, names, content, and template load.
5. Confirm a Draft or Ready invitation cannot be opened anonymously.

### 5.6 Reject and unhost tests

Reject test:

1. Submit a test publishing request.
2. Reject it with a visible reason.
3. Confirm no deployment row becomes LIVE.
4. Confirm the invitation returns to Draft.

Unhost test:

1. Deploy a test invitation.
2. Delete/unhost it as the owner or administrator.
3. Confirm deployment and deployment-request rows are deleted.
4. Confirm the invitation returns to Draft.

## 6. Remaining blockers

The following cannot be marked complete from this local workspace:

- Supabase migration not applied live.
- Supabase service-role key not available locally.
- Vercel deploy hook URL not available locally.
- Vercel project linkage and production deployment not authenticated locally.
- Live end-to-end publish/approve/public-flow click-through not executed.

Required before final production verification:

1. Apply the migration.
2. Set `SUPABASE_SERVICE_ROLE_KEY` in Vercel.
3. Connect/confirm the Vercel project.
4. Set public site variables.
5. Optionally set `VERCEL_DEPLOY_HOOK_URL`.
6. Execute the manual client/admin/public test.
