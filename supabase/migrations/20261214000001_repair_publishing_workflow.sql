-- CandyInvito Publishing System & RSVP Workflow Repair Migration
-- Idempotent migration aligning live Supabase schema and RLS with the verified publishing state machine.

-- 1. Ensure optional columns exist cleanly for RSVPs, Notifications, and Deployments
ALTER TABLE public.rsvps
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS attending BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS guests_count INTEGER DEFAULT 1,
  ADD COLUMN IF NOT EXISTS message TEXT;

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS link TEXT;

ALTER TABLE public.deployment_requests
  ADD COLUMN IF NOT EXISTS rejection_reason TEXT,
  ADD COLUMN IF NOT EXISTS reviewed_by UUID,
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS hosted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

-- 2. Strengthen public live check so pending/draft/rejected invitations cannot leak publicly
CREATE OR REPLACE FUNCTION public.is_invitation_published_and_live(inv_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.invitations i
    WHERE i.id = inv_id
      AND (
        EXISTS (
          SELECT 1
          FROM public.deployment_requests dr
          WHERE dr.invitation_id = i.id
            AND dr.status = 'HOSTED'
            AND (dr.expires_at IS NULL OR dr.expires_at > now())
        )
        OR EXISTS (
          SELECT 1
          FROM public.deployments d
          WHERE d.invitation_id = i.id
            AND d.status = 'LIVE'
            AND (d.expires_at IS NULL OR d.expires_at > now())
        )
      )
  );
$$;

-- 2b. Ensure public guests can read published/live invitations regardless of status casing
DROP POLICY IF EXISTS "Public can read active published invitations" ON public.invitations;
CREATE POLICY "Public can read active published invitations"
  ON public.invitations
  FOR SELECT
  TO anon, authenticated
  USING (
    UPPER(status) = 'PUBLISHED'
    AND public.is_invitation_published_and_live(id)
  );

-- 2b. Harden public.is_admin(). Admins must be explicitly assigned role = 'ADMIN'.
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users u
    WHERE u.id = auth.uid()
      AND UPPER(COALESCE(u.role, '')) = 'ADMIN'
  )
  ;
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

-- 3. Align public.deployments RLS with admin deployment execution + public verification
ALTER TABLE public.deployments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view live deployments" ON public.deployments;
CREATE POLICY "Public can view live deployments"
  ON public.deployments
  FOR SELECT
  TO anon, authenticated
  USING (
    status = 'LIVE'
    AND (expires_at IS NULL OR expires_at > now())
  );

DROP POLICY IF EXISTS "Owners can view their own deployments" ON public.deployments;
CREATE POLICY "Owners can view their own deployments"
  ON public.deployments
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.invitations i
      WHERE i.id = deployments.invitation_id
        AND i.client_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Owners can delete their own deployments" ON public.deployments;
CREATE POLICY "Owners can delete their own deployments"
  ON public.deployments
  FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.invitations i
      WHERE i.id = deployments.invitation_id
        AND i.client_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Admins can manage all deployments" ON public.deployments;
CREATE POLICY "Admins can manage all deployments"
  ON public.deployments
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 4. Fix guest RSVP insertion for published/live invitations (case-insensitive status check)
DROP POLICY IF EXISTS "Public can insert RSVPs to published invitations" ON public.rsvps;
DROP POLICY IF EXISTS "Anon can insert RSVPs to live invitations" ON public.rsvps;

CREATE POLICY "Public can insert RSVPs to published invitations"
  ON public.rsvps
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.invitations i
      WHERE i.id = rsvps.invitation_id
        AND (
          UPPER(i.status) = 'PUBLISHED'
          OR public.is_invitation_published_and_live(i.id)
        )
    )
  );

-- 4b. Owner/admin deployment request policies
DROP POLICY IF EXISTS "Clients can read own deployment requests" ON public.deployment_requests;
CREATE POLICY "Clients can read own deployment requests"
  ON public.deployment_requests
  FOR SELECT
  TO authenticated
  USING (
    requested_by = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.invitations i
      WHERE i.id = deployment_requests.invitation_id
        AND i.client_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Clients can insert own deployment requests" ON public.deployment_requests;
CREATE POLICY "Clients can insert own deployment requests"
  ON public.deployment_requests
  FOR INSERT
  TO authenticated
  WITH CHECK (
    status = 'PENDING'
    AND (
      requested_by = auth.uid()
      OR EXISTS (
        SELECT 1
        FROM public.invitations i
        WHERE i.id = deployment_requests.invitation_id
          AND i.client_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "Admins full access deployment_requests" ON public.deployment_requests;
CREATE POLICY "Admins full access deployment_requests"
  ON public.deployment_requests
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 5. Allow administrators to insert client status notifications (approved/hosted/rejected)
DROP POLICY IF EXISTS "Admins can insert notifications" ON public.notifications;
CREATE POLICY "Admins can insert notifications"
  ON public.notifications
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin() OR auth.uid() = user_id);

-- 6. Allow owners to delete their own deployment requests
ALTER TABLE public.deployment_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Owners can delete own deployment requests" ON public.deployment_requests;
CREATE POLICY "Owners can delete own deployment requests"
  ON public.deployment_requests
  FOR DELETE
  TO authenticated
  USING (
    requested_by = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.invitations i
      WHERE i.id = deployment_requests.invitation_id
        AND i.client_id = auth.uid()
    )
  );

-- 7. Keep RSVP statuses and optional columns aligned across all clients
ALTER TABLE public.rsvps ALTER COLUMN email DROP NOT NULL;

DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  FOR constraint_name IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.rsvps'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.rsvps DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END $$;

ALTER TABLE public.rsvps
  ADD CONSTRAINT rsvps_status_check
  CHECK (status IN ('ATTENDING', 'NOT_ATTENDING', 'DECLINED', 'PENDING'));
