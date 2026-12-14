import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, useEffect } from "react";
import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { supabase } from "../lib/supabase";
import { useAuth } from "../lib/auth-context";
import { deploymentRequestRepository, invitationRepository } from "../lib/repositories";
import {
  Loader2,
  ArrowLeft,
  UploadCloud,
  CheckCircle2,
  Globe,
  Clock,
  Settings,
  Sparkles,
  ExternalLink,
} from "lucide-react";
import { toast } from "sonner";
import { TemplateRenderer } from "../templates/TemplateRegistry";
import { resolvePublishingStatus } from "../lib/publishing";

const serverGetPublicInvitation = createServerFn({ method: "POST" })
  .validator((data: any) => data)
  .handler(async (ctx) => {
    const { slug, supabaseUrl, supabaseKey } = ctx.data || (ctx as any);
    const url = process.env["VITE_SUPABASE_URL"] || supabaseUrl;
    const key =
      process.env["SUPABASE_SERVICE_ROLE_KEY"] ||
      process.env["VITE_SUPABASE_ANON_KEY"] ||
      supabaseKey;

    if (!url || !key) {
      return {
        invitation: null,
        deployment: null,
        hostedDeployment: null,
        error: "Missing Supabase configuration",
      };
    }

    const client = createClient(url, key, { auth: { persistSession: false } });
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(slug);

    const { data: inv, error: invErr } = await (
      isUuid
        ? client.from("invitations").select("*").or(`slug.eq.${slug},id.eq.${slug}`)
        : client.from("invitations").select("*").eq("slug", slug)
    ).maybeSingle();

    if (!inv || invErr) {
      return {
        invitation: null,
        deployment: null,
        hostedDeployment: null,
        error: invErr?.message || "Invitation not found",
      };
    }

    const [{ data: dep }, { data: hostedDep }] = await Promise.all([
      client
        .from("deployment_requests")
        .select("*")
        .eq("invitation_id", inv.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      client
        .from("deployments")
        .select("*")
        .eq("invitation_id", inv.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    return {
      invitation: inv,
      deployment: dep || null,
      hostedDeployment: hostedDep || null,
    };
  });

export const Route = createFileRoute("/i/$slug")({
  component: InvitationRenderer,
  errorComponent: ({ error }: { error: any }) => {
    return (
      <div className="min-h-screen bg-[#201814] text-white flex flex-col items-center justify-center font-sans space-y-6 p-8">
        <div className="text-center w-full max-w-xl bg-white/5 border border-white/10 rounded-2xl p-8 backdrop-blur-md">
          <Globe className="w-12 h-12 text-[#DCA963] mx-auto mb-4" />
          <h1 className="text-2xl font-serif mb-2">Invitation Viewer</h1>
          <p className="text-white/60 text-xs uppercase tracking-widest mb-6">
            Failed to render this template
          </p>
          <div className="bg-black/40 p-4 rounded-xl text-left overflow-auto border border-white/10 text-rose-300 font-mono text-xs max-h-48 break-words mb-6">
            <p className="font-bold">{error?.message || "Unknown error"}</p>
          </div>
          <button
            onClick={() => window.location.reload()}
            className="bg-[#DCA963] text-[#201814] font-bold px-6 py-2.5 rounded-full text-xs uppercase tracking-widest hover:bg-[#C99750] transition-colors"
          >
            Reload Invitation
          </button>
        </div>
      </div>
    );
  },
});

function InvitationRenderer() {
  const { slug } = Route.useParams();
  const { user } = useAuth();
  const [invitation, setInvitation] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPublishing, setIsPublishing] = useState(false);
  const [latestRequest, setLatestRequest] = useState<any>(null);
  const [latestDeployment, setLatestDeployment] = useState<any>(null);

  const isPreviewMode =
    typeof window !== "undefined" &&
    (window.location.search.includes("mode=preview") ||
      window.location.search.includes("mode=builder"));

  const fetchInvitation = async () => {
    try {
      const url = import.meta.env["VITE_SUPABASE_URL"];
      const key = import.meta.env["VITE_SUPABASE_ANON_KEY"];

      // 1. Try server function to fetch regardless of anonymous RLS policies
      try {
        const res = await serverGetPublicInvitation({
          data: { slug, supabaseUrl: url, supabaseKey: key },
        });

        if (res?.invitation) {
          setInvitation(res.invitation);
          setLatestRequest(res.deployment || null);
          setLatestDeployment(res.hostedDeployment || null);
          return;
        }
      } catch (srvErr) {
        console.warn("Server fetch warning, attempting direct client fetch:", srvErr);
      }

      // 2. Client fallback fetch
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(slug);
      const { data: inv } = await (
        isUuid
          ? supabase.from("invitations").select("*").or(`slug.eq.${slug},id.eq.${slug}`)
          : supabase.from("invitations").select("*").eq("slug", slug)
      ).maybeSingle();

      if (inv) {
        setInvitation(inv);

        try {
          const [{ data: dep }, { data: hostedDep }] = await Promise.all([
            supabase
              .from("deployment_requests")
              .select("*")
              .eq("invitation_id", inv.id)
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle(),
            supabase
              .from("deployments")
              .select("*")
              .eq("invitation_id", inv.id)
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle(),
          ]);
          if (dep) setLatestRequest(dep);
          if (hostedDep) setLatestDeployment(hostedDep);
        } catch {}

        return;
      }

      // 3. Check local storage fallback
      const localInvites = JSON.parse(localStorage.getItem("local_invitations") || "{}");
      const localMatch =
        localInvites[slug] ||
        Object.values(localInvites).find((i: any) => i?.slug === slug || i?.id === slug);
      if (localMatch) {
        setInvitation(localMatch);
        return;
      }

      setError("404");
    } catch (err) {
      console.error("Fetch error:", err);
      const localInvites = JSON.parse(localStorage.getItem("local_invitations") || "{}");
      const localMatch =
        localInvites[slug] ||
        Object.values(localInvites).find((i: any) => i?.slug === slug || i?.id === slug);
      if (localMatch) {
        setInvitation(localMatch);
      } else {
        setError("404");
      }
    }
  };

  useEffect(() => {
    fetchInvitation();
  }, [slug]);

  const handlePublish = async () => {
    if (!invitation || isPublishing) return;
    setIsPublishing(true);
    try {
      const userId = user?.id || invitation.client_id;
      if (!userId) {
        toast.error("Please log in to publish your invitation.");
        return;
      }

      const res = await deploymentRequestRepository.submitPublishRequest(
        invitation.id,
        userId,
        invitation,
      );

      if (res.request) setLatestRequest(res.request);
      if (res.invitation) setInvitation(res.invitation);

      if (res.deduplicated) {
        toast.info("A publish request is already awaiting admin review.");
      } else {
        toast.success(
          "Publish request submitted for admin approval! Your guest link will be created once approved and deployed.",
        );
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to submit deployment request.");
    } finally {
      setIsPublishing(false);
    }
  };

  if (error) {
    return (
      <div className="min-h-screen bg-[#201814] text-[#FAF9F6] flex flex-col items-center justify-center font-sans p-6 text-center">
        <div className="max-w-md bg-white/5 border border-white/10 rounded-2xl p-8 backdrop-blur-md">
          <Globe className="w-12 h-12 text-[#DCA963] mx-auto mb-4" />
          <h1 className="text-3xl font-display font-medium mb-2">Invitation Not Found</h1>
          <p className="text-white/60 text-sm mb-6">
            The link you followed may be invalid or the invitation is still being prepared.
          </p>
          <a
            href="/"
            className="inline-block bg-[#DCA963] text-[#201814] font-bold px-6 py-2.5 rounded-full text-xs uppercase tracking-widest hover:bg-[#C99750] transition-colors"
          >
            Go Home
          </a>
        </div>
      </div>
    );
  }

  if (!invitation) {
    return (
      <div className="min-h-screen bg-[#201814] text-[#FAF9F6] flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-[#DCA963]" />
      </div>
    );
  }

  const isOwnerOrAdmin =
    user?.role === "ADMIN" || (user && invitation && user.id === invitation.client_id);

  const publishingSummary = resolvePublishingStatus(
    invitation,
    latestRequest,
    latestDeployment,
  );
  const isPublished = publishingSummary.isLive;

  // Unauthenticated guests may ONLY view verified live/published invitations
  if (!isPublished && !isOwnerOrAdmin) {
    return (
      <div className="min-h-screen bg-[#201814] text-[#FAF9F6] flex flex-col items-center justify-center font-sans p-6 text-center">
        <div className="max-w-md bg-white/5 border border-white/10 rounded-2xl p-8 backdrop-blur-md">
          <Clock className="w-12 h-12 text-amber-400 mx-auto mb-4" />
          <h1 className="text-3xl font-display font-medium text-amber-300 mb-2">
            {invitation.couple_names || "Wedding Invitation"}
          </h1>
          <p className="text-xs uppercase tracking-widest text-amber-200/80 mb-3">
            {publishingSummary.label}
          </p>
          <p className="text-white/70 text-sm mb-6">
            {publishingSummary.isExpired
              ? "The hosting time duration for this invitation has expired."
              : publishingSummary.state === "PENDING_APPROVAL" ||
                  publishingSummary.state === "APPROVED" ||
                  publishingSummary.state === "DEPLOYING"
                ? "This invitation has been submitted and is currently awaiting admin approval and deployment."
                : "This invitation is currently in preparation and is not yet live for public guests."}
          </p>
          {user && (
            <Link
              to={`/client/builder/${invitation.slug}`}
              className="inline-block bg-[#DCA963] text-[#201814] font-bold px-6 py-2.5 rounded-full text-xs uppercase tracking-widest hover:bg-[#C99750] transition-colors"
            >
              Open in Studio Builder
            </Link>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full relative">
      {/* Floating Preview & Publish Banner (when in preview mode or for owner/admin) */}
      {(isPreviewMode || isOwnerOrAdmin) && (
        <header className="sticky top-0 z-50 bg-[#201814]/95 text-[#FAF9F6] backdrop-blur-md px-6 py-3 border-b border-white/10 flex items-center justify-between shadow-lg font-sans">
          <div className="flex items-center gap-3">
            {user?.role === "ADMIN" ? (
              <Link
                to="/admin/invitations"
                className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#DCA963] hover:text-white transition-colors"
              >
                <ArrowLeft size={14} /> Back to Admin
              </Link>
            ) : (
              <Link
                to={`/client/builder/${invitation.slug}`}
                className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#DCA963] hover:text-white transition-colors"
              >
                <ArrowLeft size={14} /> Back to Editor
              </Link>
            )}
            <div className="h-4 w-px bg-white/20 hidden sm:block" />
            <div className="hidden sm:flex items-center gap-2 text-xs text-white/70">
              <span>{user?.role === "ADMIN" ? "Admin Preview:" : "Preview Mode:"}</span>
              <span className="font-semibold text-white">
                {invitation.couple_names || "Wedding Invitation"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {publishingSummary.state === "PUBLISHED" ? (
              <span className="flex items-center gap-1.5 bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest">
                <CheckCircle2 size={12} /> Published & Live
              </span>
            ) : publishingSummary.state === "PENDING_APPROVAL" ? (
              <span className="flex items-center gap-1.5 bg-blue-500/20 text-blue-300 border border-blue-500/30 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest">
                <Clock size={12} /> Awaiting Admin Approval
              </span>
            ) : publishingSummary.state === "DEPLOYING" ? (
              <span className="flex items-center gap-1.5 bg-amber-500/20 text-amber-300 border border-amber-500/30 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest">
                <Loader2 size={12} className="animate-spin" /> Deployment in Progress
              </span>
            ) : publishingSummary.state === "APPROVED" ? (
              <span className="flex items-center gap-1.5 bg-amber-500/20 text-amber-300 border border-amber-500/30 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest">
                <CheckCircle2 size={12} /> Approved
              </span>
            ) : publishingSummary.state === "DEPLOYMENT_FAILED" ? (
              <span className="flex items-center gap-1.5 bg-rose-500/20 text-rose-300 border border-rose-500/30 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest">
                Deployment Failed
              </span>
            ) : user?.role === "ADMIN" ? (
              <Link
                to="/admin/deployments"
                className="flex items-center gap-1.5 bg-[#DCA963] hover:bg-[#C99750] text-[#201814] font-bold px-4 py-1.5 rounded-full text-xs uppercase tracking-widest transition-colors shadow-sm"
              >
                <Settings size={13} /> Admin Deployments
              </Link>
            ) : publishingSummary.canPublish ? (
              <button
                onClick={handlePublish}
                disabled={isPublishing}
                className="flex items-center gap-2 bg-[#DCA963] hover:bg-[#C99750] text-[#201814] font-bold px-4 py-1.5 rounded-full text-xs uppercase tracking-widest transition-colors shadow-sm disabled:opacity-50"
              >
                {isPublishing ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <UploadCloud size={14} />
                )}
                {isPublishing ? "Submitting..." : "Publish / Request Hosting"}
              </button>
            ) : null}
          </div>
        </header>
      )}

      {/* Render Selected Theme */}
      <TemplateRenderer
        templateId={invitation.template_id}
        data={invitation.content || {}}
        invitationId={invitation.id}
      />
    </div>
  );
}
