BEGIN;

CREATE OR REPLACE FUNCTION public.is_invitation_published_and_live(inv_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.deployments AS d
    WHERE d.invitation_id = inv_id
      AND d.status = 'LIVE'
      AND d.live_from <= pg_catalog.now()
      AND (
        d.expires_at IS NULL
        OR d.expires_at > pg_catalog.now()
      )
  );
$function$;

REVOKE ALL ON FUNCTION public.is_invitation_published_and_live(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_invitation_published_and_live(UUID)
  TO anon, authenticated, service_role;

COMMIT;
