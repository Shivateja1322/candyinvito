import type { DeploymentRequest, HostedDeployment, Invitation } from "./types";

export type CanonicalPublishingState =
  | "DRAFT"
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "DEPLOYING"
  | "PUBLISHED"
  | "REJECTED"
  | "DEPLOYMENT_FAILED";

export type CanonicalRequestState =
  | "PENDING"
  | "APPROVED"
  | "REJECTED"
  | "PROCESSING"
  | "COMPLETED"
  | "FAILED";

export const DEPLOYMENT_FAILED_PREFIX = "[DEPLOYMENT_FAILED] ";
export const DEFAULT_PRODUCTION_ORIGIN = "https://candyinvito.vercel.app";

export interface PublishingSummary {
  state: CanonicalPublishingState;
  requestState: CanonicalRequestState | null;
  label: string;
  description: string;
  publicUrl: string | null;
  rejectionReason: string | null;
  errorMessage: string | null;
  canPublish: boolean;
  canRetry: boolean;
  isLive: boolean;
  isExpired: boolean;
  durationDays: number | null;
  expiresAt: string | null;
}

export function isLocalOrigin(url?: string | null): boolean {
  if (!url) return false;
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/|$)/i.test(
    url.trim(),
  );
}

export function resolvePublicSiteOrigin(explicitOrigin?: string): string {
  const candidates = [
    explicitOrigin,
    typeof import.meta !== "undefined" && (import.meta as any).env
      ? (import.meta as any).env["VITE_PUBLIC_SITE_URL"]
      : undefined,
    typeof globalThis !== "undefined" && (globalThis as any).process?.env
      ? (globalThis as any).process.env["PUBLIC_SITE_URL"] ||
        (globalThis as any).process.env["SITE_URL"] ||
        (globalThis as any).process.env["VITE_PUBLIC_SITE_URL"]
      : undefined,
    typeof window !== "undefined" ? window.location?.origin : undefined,
  ];

  for (const raw of candidates) {
    const trimmed = (raw || "").trim().replace(/\/+$/, "");
    if (
      trimmed &&
      /^https?:\/\/[^/\s]+/i.test(trimmed) &&
      !isLocalOrigin(trimmed)
    ) {
      return trimmed;
    }
  }
  return DEFAULT_PRODUCTION_ORIGIN;
}

export function buildPublicInvitationUrl(slug?: string, origin?: string): string | null {
  if (!slug) return null;
  const resolvedOrigin = resolvePublicSiteOrigin(origin);
  return `${resolvedOrigin.replace(/\/+$/, "")}/i/${slug}`;
}

export function extractDeploymentError(rejectionReason?: string | null): string | null {
  if (!rejectionReason) return null;
  if (rejectionReason.startsWith(DEPLOYMENT_FAILED_PREFIX)) {
    return rejectionReason.slice(DEPLOYMENT_FAILED_PREFIX.length).trim() || "Deployment failed.";
  }
  return null;
}

export interface PublicDeploymentCandidate {
  invitation_id?: string | null;
  status?: string | null;
  live_from?: string | null;
  expires_at?: string | null;
}

export function isInvitationPubliclyAccessible(
  invitation: { id?: string | null; status?: string | null } | null | undefined,
  deployments:
    | PublicDeploymentCandidate
    | readonly PublicDeploymentCandidate[]
    | null
    | undefined,
  now: Date = new Date(),
): boolean {
  if (
    !invitation?.id ||
    invitation.status?.trim().toUpperCase() !== "PUBLISHED"
  ) {
    return false;
  }

  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) return false;

  const candidates: readonly PublicDeploymentCandidate[] = Array.isArray(deployments)
    ? deployments
    : deployments
      ? [deployments]
      : [];

  return candidates.some((deployment) => {
    if (
      deployment.invitation_id !== invitation.id ||
      deployment.status?.trim().toUpperCase() !== "LIVE" ||
      !deployment.live_from
    ) {
      return false;
    }

    const liveFromMs = Date.parse(deployment.live_from);
    if (!Number.isFinite(liveFromMs) || liveFromMs > nowMs) return false;
    if (deployment.expires_at === null) return true;

    const expiresAtMs = Date.parse(deployment.expires_at || "");
    return Number.isFinite(expiresAtMs) && expiresAtMs > nowMs;
  });
}

export function resolvePublishingStatus(
  invitation?: Partial<Invitation> | null,
  latestRequest?: Partial<DeploymentRequest> | null,
  latestDeployment?: Partial<HostedDeployment> | null,
  origin?: string,
): PublishingSummary {
  const reqStatus = latestRequest?.status?.toUpperCase();
  const depStatus = latestDeployment?.status?.toUpperCase();
  const invStatus = (invitation?.status || "Draft").toUpperCase();
  const rawReason = latestRequest?.rejection_reason || null;
  const depError = extractDeploymentError(rawReason);

  const nowDate = new Date();
  const now = nowDate.getTime();
  const isPubliclyLive = isInvitationPubliclyAccessible(
    invitation,
    latestDeployment,
    nowDate,
  );
  const depBelongsToRequest =
    !latestRequest ||
    !latestDeployment ||
    !latestDeployment.deployment_request_id ||
    latestDeployment.deployment_request_id === latestRequest.id;

  const effectiveDepStatus = depBelongsToRequest ? depStatus : undefined;
  const durationDays =
    depBelongsToRequest && typeof latestDeployment?.duration_days === "number"
      ? latestDeployment.duration_days
      : null;
  const expiresAt = depBelongsToRequest
    ? latestDeployment?.expires_at || latestRequest?.expires_at || null
    : latestRequest?.expires_at || null;
  const isExpired = expiresAt ? new Date(expiresAt).getTime() <= now : false;

  // Public availability depends on an active deployment, not request status.
  if (isPubliclyLive) {
    const rawDbUrl = latestDeployment?.public_url;
    const publicUrl =
      rawDbUrl && !isLocalOrigin(rawDbUrl)
        ? rawDbUrl
        : buildPublicInvitationUrl(invitation?.slug, origin);

    return {
      state: "PUBLISHED",
      requestState: "COMPLETED",
      label: "Published successfully",
      description: "Your invitation is live and accessible to guests.",
      publicUrl,
      rejectionReason: null,
      errorMessage: null,
      canPublish: false,
      canRetry: false,
      isLive: true,
      isExpired: false,
      durationDays:
        typeof latestDeployment?.duration_days === "number"
          ? latestDeployment.duration_days
          : null,
      expiresAt: latestDeployment?.expires_at || null,
    };
  }

  // 1. Pending admin review (takes precedence over stale prior deployments)
  if (reqStatus === "PENDING") {
    return {
      state: "PENDING_APPROVAL",
      requestState: "PENDING",
      label: "Awaiting admin approval",
      description: "Submitted for admin review. A live guest link will appear once approved and deployed.",
      publicUrl: null,
      rejectionReason: null,
      errorMessage: null,
      canPublish: false,
      canRetry: false,
      isLive: false,
      isExpired: false,
      durationDays: null,
      expiresAt: null,
    };
  }

  // 2. Rejected by admin
  if (reqStatus === "REJECTED") {
    return {
      state: "REJECTED",
      requestState: "REJECTED",
      label: "Rejected",
      description: rawReason
        ? `Changes requested: ${rawReason}`
        : "Admin requested updates before publishing.",
      publicUrl: null,
      rejectionReason: rawReason,
      errorMessage: null,
      canPublish: true,
      canRetry: false,
      isLive: false,
      isExpired: false,
      durationDays: null,
      expiresAt: null,
    };
  }

  // 3. Deployment failed
  if (effectiveDepStatus === "ERROR" || depError) {
    return {
      state: "DEPLOYMENT_FAILED",
      requestState: "FAILED",
      label: "Deployment failed",
      description: depError || "The hosting deployment encountered an error and needs retry.",
      publicUrl: null,
      rejectionReason: null,
      errorMessage: depError || "Deployment verification failed.",
      canPublish: false,
      canRetry: true,
      isLive: false,
      isExpired: false,
      durationDays,
      expiresAt: null,
    };
  }

  // 4. Deployment currently initializing / in progress
  if (effectiveDepStatus === "INITIALIZING") {
    return {
      state: "DEPLOYING",
      requestState: "PROCESSING",
      label: "Deployment in progress",
      description: "Your approved invitation is currently being provisioned.",
      publicUrl: null,
      rejectionReason: null,
      errorMessage: null,
      canPublish: false,
      canRetry: false,
      isLive: false,
      isExpired: false,
      durationDays,
      expiresAt: null,
    };
  }

  // 6. Approved and awaiting deployment trigger (precedes invStatus === "READY")
  if (reqStatus === "APPROVED" && !isExpired) {
    return {
      state: "APPROVED",
      requestState: "APPROVED",
      label: "Approved",
      description: "Approved by admin and ready to be deployed.",
      publicUrl: null,
      rejectionReason: null,
      errorMessage: null,
      canPublish: false,
      canRetry: true,
      isLive: false,
      isExpired: false,
      durationDays,
      expiresAt: null,
    };
  }

  // 7. Fallback when only invitation Ready status is loaded
  if (invStatus === "READY" && !isExpired) {
    return {
      state: "PENDING_APPROVAL",
      requestState: "PENDING",
      label: "Awaiting admin approval",
      description: "Submitted for admin review. A live guest link will appear once approved and deployed.",
      publicUrl: null,
      rejectionReason: null,
      errorMessage: null,
      canPublish: false,
      canRetry: false,
      isLive: false,
      isExpired: false,
      durationDays: null,
      expiresAt: null,
    };
  }

  // 8. Default: Draft (or expired)
  return {
    state: "DRAFT",
    requestState: null,
    label: isExpired ? "Expired" : "Draft",
    description: isExpired
      ? "Previous hosting window expired. Edit and publish to re-submit."
      : "Editing in studio. Click Publish when ready for admin approval.",
    publicUrl: null,
    rejectionReason: null,
    errorMessage: null,
    canPublish: true,
    canRetry: isExpired,
    isLive: false,
    isExpired,
    durationDays,
    expiresAt: isExpired ? expiresAt : null,
  };
}
