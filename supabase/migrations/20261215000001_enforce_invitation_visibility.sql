-- Ensure database-level reads cannot expose invitations that are not live.
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read invitations"
  ON public.invitations;

DROP POLICY IF EXISTS "Restrict anonymous invitation reads to live publications"
  ON public.invitations;
CREATE POLICY "Restrict anonymous invitation reads to live publications"
  ON public.invitations
  AS RESTRICTIVE
  FOR SELECT
  TO anon
  USING (
    UPPER(COALESCE(status, '')) = 'PUBLISHED'
    AND public.is_invitation_published_and_live(id)
  );

DROP POLICY IF EXISTS "Restrict authenticated invitation reads to owner admin or live"
  ON public.invitations;
CREATE POLICY "Restrict authenticated invitation reads to owner admin or live"
  ON public.invitations
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    client_id = auth.uid()
    OR public.is_admin()
    OR (
      UPPER(COALESCE(status, '')) = 'PUBLISHED'
      AND public.is_invitation_published_and_live(id)
    )
  );

-- Remove broad or legacy guest-insert policies. The owner and admin RSVP
-- policies are intentionally left in place.
ALTER TABLE public.rsvps ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can insert RSVPs"
  ON public.rsvps;
DROP POLICY IF EXISTS "Public can insert RSVPs to published invitations"
  ON public.rsvps;
DROP POLICY IF EXISTS "Public can insert RSVP for active published invitations"
  ON public.rsvps;
CREATE POLICY "Public can insert RSVP for active published invitations"
  ON public.rsvps
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.invitations i
      WHERE i.id = rsvps.invitation_id
        AND UPPER(COALESCE(i.status, '')) = 'PUBLISHED'
        AND public.is_invitation_published_and_live(i.id)
    )
  );
