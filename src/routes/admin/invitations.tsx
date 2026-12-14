import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect } from "react";
import { supabase } from "../../lib/supabase";
import { useAuth } from "../../lib/auth-context";
import {
  invitationRepository,
  deploymentRequestRepository,
  hostedDeploymentRepository,
} from "../../lib/repositories";
import { resolvePublicSiteOrigin, resolvePublishingStatus } from "../../lib/publishing";
import { toast } from "sonner";
import {
  Loader2,
  Search,
  Filter,
  Eye,
  Trash2,
  Copy,
  ExternalLink,
  Sparkles,
  Mail,
  Calendar,
  Layers,
  Globe,
} from "lucide-react";
import { HostedDeployment, Invitation, DeploymentRequest } from "../../lib/types";

export const Route = createFileRoute("/admin/invitations")({
  component: InvitationsPage,
});

function InvitationsPage() {
  const { user } = useAuth();
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [deploymentReqs, setDeploymentReqs] = useState<Record<string, DeploymentRequest>>({});
  const [hostedDeployments, setHostedDeployments] = useState<Record<string, HostedDeployment>>({});
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [isDeleting, setIsDeleting] = useState<string | null>(null);
  const [isHostingId, setIsHostingId] = useState<string | null>(null);
  const [durationPickerInvId, setDurationPickerInvId] = useState<string | null>(null);
  const [hostDuration, setHostDuration] = useState("90");
  const [customDays, setCustomDays] = useState("14");

  const getSelectedDurationDays = () => {
    const raw =
      hostDuration === "custom"
        ? parseInt(customDays, 10)
        : parseInt(hostDuration, 10);
    return Number.isFinite(raw) && raw > 0 ? Math.min(raw, 3650) : 90;
  };

  const fetchInvitations = async () => {
    try {
      setLoading(true);
      const [data, reqs, deps] = await Promise.all([
        invitationRepository.list(),
        deploymentRequestRepository.list().catch(() => [] as DeploymentRequest[]),
        hostedDeploymentRepository.list().catch(() => [] as HostedDeployment[]),
      ]);
      setInvitations(data);
      const reqMap: Record<string, DeploymentRequest> = {};
      reqs.forEach((r) => {
        if (!reqMap[r.invitation_id]) reqMap[r.invitation_id] = r;
      });
      const depMap: Record<string, HostedDeployment> = {};
      deps.forEach((d) => {
        if (!depMap[d.invitation_id]) depMap[d.invitation_id] = d;
      });
      setDeploymentReqs(reqMap);
      setHostedDeployments(depMap);
    } catch (err: any) {
      toast.error(err.message || "Failed to load invitations");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchInvitations();

    // Enable realtime sync on invitations table
    const channel = supabase
      .channel("admin-invitations-sync")
      .on("postgres_changes", { event: "*", schema: "public", table: "invitations" }, () =>
        fetchInvitations(),
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  const handleDeleteInvitation = async (id: string, title: string) => {
    if (
      !window.confirm(
        `Are you sure you want to delete invitation "${title}"?\n\nThis will remove all associated RSVPs and deployment requests permanently.`,
      )
    ) {
      return;
    }

    setIsDeleting(id);
    try {
      await invitationRepository.remove(id);
      setInvitations((prev) => prev.filter((i) => i.id !== id));
      toast.success(`Invitation "${title}" deleted.`);
    } catch (err: any) {
      toast.error(err.message || "Failed to delete invitation.");
    } finally {
      setIsDeleting(null);
    }
  };

  const handleDirectHost = async (inv: Invitation, durationOverride?: number) => {
    if (!user || isHostingId) return;
    const durationDays = durationOverride || getSelectedDurationDays();
    const vercelOrigin = resolvePublicSiteOrigin();
    setIsHostingId(inv.id);
    try {
      const res = await deploymentRequestRepository.approveAndDeploy({
        ...(deploymentReqs[inv.id]?.id ? { requestId: deploymentReqs[inv.id]!.id } : {}),
        invitationId: inv.id,
        durationDays,
        origin: vercelOrigin,
      });
      if (!res.ok) {
        toast.error(res.error || "Deployment failed during verification.");
        await fetchInvitations();
        return;
      }
      setDurationPickerInvId(null);
      await fetchInvitations();
      toast.success(`"${inv.couple_names || inv.slug}" is now Live on Vercel for ${durationDays} days!`, {
        description: res.publicUrl || undefined,
      });
    } catch (err: any) {
      toast.error(err.message || "Failed to deploy invitation.");
    } finally {
      setIsHostingId(null);
    }
  };

  const copyToClipboard = async (text: string) => {
    if (!text) return;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        toast.success("Link copied to clipboard!");
        return;
      }
    } catch (e) {}
    try {
      const textArea = document.createElement("textarea");
      textArea.value = text;
      textArea.style.position = "fixed";
      textArea.style.left = "-999999px";
      document.body.appendChild(textArea);
      textArea.focus();
      textArea.select();
      document.execCommand("copy");
      document.body.removeChild(textArea);
      toast.success("Link copied to clipboard!");
    } catch {
      toast.error("Failed to copy link.");
    }
  };

  const filtered = invitations.filter((inv) => {
    const depReq = deploymentReqs[inv.id];
    const dep = hostedDeployments[inv.id];
    const summary = resolvePublishingStatus(inv, depReq, dep);
    if (statusFilter !== "ALL") {
      if (statusFilter === "HOSTED") {
        if (!summary.isLive) return false;
      } else if (statusFilter === "PENDING") {
        if (summary.state !== "PENDING_APPROVAL") return false;
      } else {
        const invStatus = (inv.status || "Draft").toUpperCase();
        if (invStatus !== statusFilter.toUpperCase() && summary.state !== statusFilter.toUpperCase()) {
          return false;
        }
      }
    }
    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      return (
        (inv.title || "").toLowerCase().includes(term) ||
        (inv.couple_names || "").toLowerCase().includes(term) ||
        (inv.slug || "").toLowerCase().includes(term) ||
        (inv.client_id || "").toLowerCase().includes(term) ||
        (inv.template_id || "").toLowerCase().includes(term)
      );
    }
    return true;
  });

  return (
    <div className="space-y-8 animate-fade-in font-sans pb-10">
      {/* Header */}
      <header className="pb-6 border-b border-[#201814]/10 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-[10px] tracking-[0.22em] uppercase text-[#201814]/50 font-bold mb-1.5 flex items-center gap-1.5">
            <Sparkles size={12} className="text-[#DCA963]" /> Studio Invitations
          </p>
          <h1 className="text-3xl sm:text-4xl font-serif font-bold tracking-tight text-[#201814]">
            Invitation Registry
          </h1>
        </div>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-black/10 rounded-full text-xs font-bold uppercase tracking-wider text-black/70 shadow-2xs">
            Showing <strong className="text-[#201814]">{filtered.length}</strong> of {invitations.length} designs
          </span>
        </div>
      </header>

      {/* Filter and Search Bar */}
      <div className="flex flex-col sm:flex-row gap-3 sm:items-center justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#201814]/40" />
          <input
            type="text"
            placeholder="Search by couple title, slug, or theme..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full bg-white border border-[#201814]/10 rounded-xl py-2.5 pl-10 pr-4 text-sm focus:outline-none focus:border-[#DCA963] shadow-xs"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="bg-white border border-[#201814]/10 rounded-xl px-4 py-2.5 text-xs font-bold uppercase tracking-wider text-[#201814] focus:outline-none focus:border-[#DCA963] shadow-xs cursor-pointer"
        >
          <option value="ALL">All Statuses</option>
          <option value="DRAFT">Draft</option>
          <option value="PENDING">Pending Approval</option>
          <option value="HOSTED">Published & Live</option>
        </select>
      </div>

      {/* Invitations Table Card */}
      <div className="rounded-2xl border border-[#201814]/10 bg-white shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-16 flex flex-col items-center justify-center gap-3">
            <Loader2 className="h-8 w-8 animate-spin text-[#DCA963]" />
            <span className="text-xs text-black/40">Loading studio invitations...</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-16 text-center">
            <div className="h-12 w-12 rounded-full bg-[#201814]/5 flex items-center justify-center mx-auto mb-4">
              <Filter className="h-6 w-6 text-[#201814]/40" />
            </div>
            <h3 className="text-lg font-serif font-bold text-[#201814]">No invitations found</h3>
            <p className="text-xs text-[#201814]/50 mt-1">Try adjusting your filters or search terms.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[620px]">
              <thead>
                <tr className="border-b border-[#201814]/5 bg-[#FAF9F6]">
                  <th className="px-5 py-4 text-[10px] font-bold tracking-widest uppercase text-[#201814]/50">
                    Couple & Slug
                  </th>
                  <th className="px-5 py-4 text-[10px] font-bold tracking-widest uppercase text-[#201814]/50">
                    Theme / Template
                  </th>
                  <th className="px-5 py-4 text-[10px] font-bold tracking-widest uppercase text-[#201814]/50">
                    Status
                  </th>
                  <th className="px-5 py-4 text-[10px] font-bold tracking-widest uppercase text-[#201814]/50">
                    Created Date
                  </th>
                  <th className="px-5 py-4 text-[10px] font-bold tracking-widest uppercase text-[#201814]/50 text-right pr-5">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#201814]/5">
                {filtered.map((inv) => {
                  const previewUrl = `/i/${inv.slug}?mode=preview`;
                  const depReq = deploymentReqs[inv.id];
                  const dep = hostedDeployments[inv.id];
                  const summary = resolvePublishingStatus(inv, depReq, dep);
                  const publicUrl = summary.publicUrl || "";
                  const isHosted = summary.state === "PUBLISHED";
                  const canAdminDeploy =
                    !isHosted &&
                    summary.state !== "REJECTED" &&
                    summary.state !== "DEPLOYING";

                  return (
                    <tr key={inv.id} className="hover:bg-[#FAF9F6]/60 transition-colors">
                      <td className="px-5 py-4">
                        <div className="flex flex-col">
                          <span className="text-sm font-bold text-[#201814]">
                            {inv.couple_names || inv.title || "Untitled Wedding"}
                          </span>
                          <span className="text-xs text-[#201814]/50 font-mono mt-0.5">
                            /{inv.slug} · ID: {inv.id.substring(0, 8)}
                          </span>
                        </div>
                      </td>
                      <td className="px-5 py-4 text-xs font-semibold text-[#201814]">
                        <span className="bg-black/5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider text-black/70 border border-black/5">
                          {inv.template_id}
                        </span>
                      </td>
                      <td className="px-5 py-4">
                        <span
                          className={`inline-flex items-center px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                            isHosted
                              ? "bg-emerald-100 text-emerald-800 border border-emerald-200"
                              : summary.state === "PENDING_APPROVAL"
                                ? "bg-amber-100 text-amber-800 border border-amber-200"
                                : summary.state === "REJECTED" ||
                                    summary.state === "DEPLOYMENT_FAILED"
                                  ? "bg-rose-100 text-rose-800 border border-rose-200"
                                  : "bg-gray-100 text-gray-700 border border-gray-200"
                          }`}
                        >
                          {summary.label}
                        </span>
                      </td>
                      <td className="px-5 py-4 text-xs text-[#201814]/70 font-medium">
                        {new Date(inv.created_at || Date.now()).toLocaleDateString(undefined, {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })}
                      </td>
                      <td className="px-5 py-4 text-right pr-5">
                        <div className="flex items-center justify-end gap-2">
                          {/* Preview Link (Never 404s) */}
                          <a
                            href={previewUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-[#201814] bg-black/5 hover:bg-[#DCA963] hover:text-[#141210] rounded-xl transition-all shadow-2xs"
                            title="Preview Invitation"
                          >
                            <Eye size={13} /> <span className="hidden sm:inline">Preview</span>
                          </a>

                          {canAdminDeploy && durationPickerInvId !== inv.id && (
                            <button
                              onClick={() => setDurationPickerInvId(inv.id)}
                              disabled={!!isHostingId}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-all shadow-2xs disabled:opacity-50"
                              title="Select duration & deploy to Vercel"
                            >
                              <Globe size={13} />
                              <span className="hidden sm:inline">
                                {summary.state === "DEPLOYMENT_FAILED"
                                  ? "Retry Deploy"
                                  : summary.isExpired
                                    ? "Extend Live"
                                    : "Deploy Live"}
                              </span>
                            </button>
                          )}

                          {durationPickerInvId === inv.id && (
                            <div className="flex items-center gap-1.5 bg-indigo-50 border border-indigo-200 p-1.5 rounded-xl">
                              <select
                                value={hostDuration}
                                onChange={(e) => setHostDuration(e.target.value)}
                                disabled={isHostingId === inv.id}
                                className="text-[11px] bg-white border border-indigo-200 rounded-lg px-2 py-1 outline-none font-semibold"
                              >
                                <option value="1">1d</option>
                                <option value="7">7d</option>
                                <option value="14">14d</option>
                                <option value="30">30d</option>
                                <option value="90">90d</option>
                                <option value="180">180d</option>
                                <option value="365">1y</option>
                                <option value="custom">Custom</option>
                              </select>
                              {hostDuration === "custom" && (
                                <input
                                  type="number"
                                  min={1}
                                  max={3650}
                                  value={customDays}
                                  onChange={(e) => setCustomDays(e.target.value)}
                                  disabled={isHostingId === inv.id}
                                  className="w-14 text-[11px] bg-white border border-indigo-200 rounded-lg px-1.5 py-1 outline-none font-semibold"
                                />
                              )}
                              <button
                                onClick={() => setDurationPickerInvId(null)}
                                disabled={isHostingId === inv.id}
                                className="text-[11px] text-black/50 hover:text-black px-1"
                              >
                                Cancel
                              </button>
                              <button
                                onClick={() => handleDirectHost(inv)}
                                disabled={isHostingId === inv.id}
                                className="text-[11px] bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-2.5 py-1 rounded-lg disabled:opacity-50 flex items-center gap-1"
                              >
                                {isHostingId === inv.id && (
                                  <Loader2 size={11} className="animate-spin" />
                                )}
                                {isHostingId === inv.id ? "Deploying..." : "Deploy"}
                              </button>
                            </div>
                          )}

                          {/* Copy Public Link ONLY when truly published/live */}
                          {isHosted && publicUrl && (
                            <button
                              onClick={() => copyToClipboard(publicUrl)}
                              className="p-2 text-black/50 hover:text-black hover:bg-black/5 rounded-xl transition-colors"
                              title="Copy Public Link"
                            >
                              <Copy size={14} />
                            </button>
                          )}

                          {/* Delete Invitation */}
                          <button
                            onClick={() =>
                              handleDeleteInvitation(
                                inv.id,
                                inv.couple_names || inv.title || inv.slug,
                              )
                            }
                            disabled={isDeleting === inv.id}
                            className="p-2 text-black/40 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition-colors"
                            title="Delete Invitation"
                          >
                            {isDeleting === inv.id ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Trash2 size={14} />
                            )}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
