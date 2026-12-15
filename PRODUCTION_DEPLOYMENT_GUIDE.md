# CandyInvito Production Deployment Guide

## Current status

The application code and Cloudflare Workers build are configured, but this environment cannot perform live verification. Supabase migration execution, Cloudflare production configuration, and the real browser workflow remain manual blockers.

Do not report the application as production-ready until all live checks in this guide pass.

## 1. Supabase migration

### Before applying

Create a Supabase database backup or snapshot. The migrations are idempotent and do not drop tables or delete records.

The migration changes:

- Optional RSVP and notification columns.
- Public live-invitation RLS.
- Strict anonymous and authenticated invitation read visibility.
- Public policies require `PUBLISHED` status and the live-check helper requires an actual started, unexpired `LIVE` deployment.
- `public.is_admin()`.
- Deployment, RSVP, and notification policies.
- Owner deletion access for deployment requests.
- RSVP status constraints.

It does not disable RLS.

### Apply in the Supabase Dashboard

1. Open the Supabase project `ushrpnifluurtqkpcysx`.
2. Open `SQL Editor`.
3. Run [20261214000001_repair_publishing_workflow.sql](supabase/migrations/20261214000001_repair_publishing_workflow.sql).
4. Then run [20261215000001_enforce_invitation_visibility.sql](supabase/migrations/20261215000001_enforce_invitation_visibility.sql).
5. Then run [20261216000001_harden_invitation_live_check.sql](supabase/migrations/20261216000001_harden_invitation_live_check.sql).
6. If the SQL editor reports an existing policy or function definition, review it before proceeding; do not rewrite previously applied migrations.

The production visibility migration (`20261215000001`) was reported as applied. For that existing production database, apply only the new forward migration (`20261216000001`); do not rerun the earlier migrations.

### Required SQL

For a new database, run [20261214000001_repair_publishing_workflow.sql](supabase/migrations/20261214000001_repair_publishing_workflow.sql), [20261215000001_enforce_invitation_visibility.sql](supabase/migrations/20261215000001_enforce_invitation_visibility.sql), and [20261216000001_harden_invitation_live_check.sql](supabase/migrations/20261216000001_harden_invitation_live_check.sql), in that order. On the existing production database, run only the new forward migration.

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

SELECT relrowsecurity
FROM pg_class
WHERE oid = 'public.invitations'::regclass;

SELECT policyname, permissive, roles, cmd, qual
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename = 'invitations';

SELECT pg_get_functiondef(p.oid)
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'is_admin';

SELECT pg_get_functiondef(
  'public.is_invitation_published_and_live(uuid)'::regprocedure
);

SELECT grantee, privilege_type
FROM information_schema.routine_privileges
WHERE specific_schema = 'public'
  AND routine_name = 'is_invitation_published_and_live'
  AND grantee IN ('anon', 'authenticated', 'service_role')
ORDER BY grantee;
```

Expected:

- Confirmed admin users have `role = 'ADMIN'`.
- RSVP columns exist.
- `notifications.link` exists.
- Owner and admin deployment-request policies exist.
- RLS is enabled on `public.invitations`; anonymous reads are limited to live published invitations, and authenticated reads are limited to owners, admins, or live published invitations.
- Public invitation and RSVP policies require `PUBLISHED` status plus `public.is_invitation_published_and_live(uuid)`, which checks for an actual `LIVE` deployment whose `live_from` has started and whose expiry is null or in the future.
- `anon`, `authenticated`, and `service_role` have `EXECUTE` on the live-check function.
- `public.is_admin()` checks only `public.users.role = 'ADMIN'`.

## 2. Cloudflare Workers configuration

### Repository build configuration

- Repository: `Shivateja1322/candyinvito`
- Production branch: `main`
- Framework/build: Vite + TanStack Start + Nitro
- Build command: `npm run build`
- Deploy command: `npx wrangler deploy`
- Build image Node.js: `.node-version` pins Node `22.23.4`; `package.json` limits Node to compatible 22.x releases.
- Nitro preset: `cloudflare_module`, with `nodejs_compat` enabled.
- Nitro generates `.output/server/wrangler.json` and the Worker entry point at `.output/server/index.mjs`.

### Cloudflare Workers Builds setup

1. Connect the Cloudflare Worker project to `Shivateja1322/candyinvito`.
2. Set `main` as the production branch.
3. Set Build Command to `npm run build`.
4. Set Deploy Command to `npx wrangler deploy`.
5. Use the repository root as the build root. Nitro generates the Wrangler configuration during the build.
6. Configure a production route or custom domain in Cloudflare after the Worker is deployed.
7. Set the build-time and Worker runtime variables listed below in Cloudflare.
8. Trigger a production build and verify it becomes active before testing invitations.

### Required environment variables

Configure public browser-build variables in the Cloudflare dashboard at **Workers & Pages > CandyInvito Worker > Settings > Build > Build variables and secrets** ([Cloudflare Workers Builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)). These variables are read by Vite during `npm run build`; changing only Worker runtime variables does not update the browser bundle. Save changes and trigger a new production build.

Set these as build variables (not secrets):

```text
VITE_SUPABASE_URL=https://<your-project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<Supabase publishable-or-anon key>
VITE_PUBLIC_SITE_URL=<public Cloudflare Worker domain>
```

Get the URL and publishable/anon key from the Supabase project's API settings. The URL and anon key are public client configuration and will be included in the browser bundle. The production build now fails with a clear error if either required value is missing, malformed, or still a placeholder.

Configure server runtime values at **Workers & Pages > CandyInvito Worker > Settings > Variables and Secrets** for the **Production** environment:

```text
SUPABASE_URL=https://<your-project-ref>.supabase.co
SUPABASE_ANON_KEY=<Supabase publishable-or-anon key>
PUBLIC_SITE_URL=<public Cloudflare Worker domain>
```

Add this as a Worker secret in the same Production environment:

```text
SUPABASE_SERVICE_ROLE_KEY=<Supabase service-role key>
```

`SUPABASE_SERVICE_ROLE_KEY` is required for server-side admin database operations and user management. It must remain a runtime secret; never add a `VITE_` prefix or place it in a build variable, `.env.example`, or browser code.

Optional server-side secret:

```text
VERCEL_DEPLOY_HOOK_URL=<Vercel deploy hook URL>
```

Only configure this optional secret if the existing integration is intentionally used to trigger a separate Vercel deployment.

### Invitation deployment behavior

The application uses a shared TanStack Start Worker with dynamic invitation routes at `/i/<slug>`. Invitation content is stored in Supabase; it is not uploaded into a separate deployment per invitation.

Therefore:

- `SUPABASE_SERVICE_ROLE_KEY` is required for secure server operations and admin user creation.
- `SUPABASE_URL` and `SUPABASE_ANON_KEY` provide the public Supabase configuration to Worker server functions at runtime.
- `VERCEL_DEPLOY_HOOK_URL` is optional and only applies if the existing server-side integration is intentionally used to trigger a separate Vercel deployment.
- If no hook is configured, approval may activate the already-deployed dynamic application. It must still pass public route and Supabase visibility verification before PUBLISHED is saved.

Never mark PUBLISHED before route verification and anonymous database visibility succeed.

## 3. Security checklist

- Publishing server functions require a valid Supabase access token.
- Publishing verifies `invitation.client_id` or an authenticated admin.
- Admin approval/rejection verifies `public.users.role = 'ADMIN'` and/or `public.is_admin()`.
- Public invitation server loading is live-state restricted.
- Draft and local-only drafts are not returned as public invitations.
- The service-role key is used only in server code.
- Worker secrets are used only in server code.
- The browser uses only the Supabase anon/publishable key.
- Client deletes must remove deployment rows or return an explicit error.
- Deployment failures keep invitations out of PUBLISHED state.
- Deployment request IDs are bound to the matching invitation ID.

## 4. Supabase and Cloudflare preflight

Run:

```powershell
npm test
npx tsc --noEmit
npm run build
npx wrangler deploy --dry-run --config .output/server/wrangler.json
git diff --check
```

These checks do not deploy the Worker or verify the production account.

Additional external checks:

```text
Cloudflare Worker connected to Shivateja1322/candyinvito
Production branch = main
Node.js build version is 22.x
Worker is deployed and its production domain resolves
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

- The invitation visibility migration (`20261215000001_enforce_invitation_visibility.sql`) has been applied to production, as confirmed by the project owner. Its live catalog state has not been independently queried from this workspace.
- The forward hardening migration (`20261216000001_harden_invitation_live_check.sql`) has not been applied to production.
- Supabase service-role key not available locally.
- Cloudflare account linkage, production domain, and live deployment are not verified locally.
- `SUPABASE_SERVICE_ROLE_KEY` and production environment settings are not available locally.
- Live end-to-end publish/approve/public-flow click-through not executed.

Required before final production verification:

1. Apply the forward hardening migration, then verify its function definition and grants with read-only Supabase catalog queries.
2. Set `SUPABASE_SERVICE_ROLE_KEY` as a Cloudflare Worker secret.
3. Connect/confirm the Cloudflare Worker project and configure its production domain.
4. Set public build variables and the runtime `PUBLIC_SITE_URL`.
5. Optionally set `VERCEL_DEPLOY_HOOK_URL` only if the existing integration is still needed.
6. Execute the manual client/admin/public test.
