import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getSupabasePublicConfig } from "./supabase-config";
import {
  DEFAULT_PRODUCTION_ORIGIN,
  DEPLOYMENT_FAILED_PREFIX,
  buildPublicInvitationUrl,
  isInvitationPubliclyAccessible,
  isLocalOrigin,
  resolvePublishingStatus,
} from "./publishing";

export interface ServerAuthInput {
  accessToken?: string | undefined;
  supabaseUrl?: string | undefined;
  supabaseKey?: string | undefined;
}

export interface ActorContext {
  url: string;
  anonKey: string;
  userClient: SupabaseClient;
  dbClient: SupabaseClient;
  authUser: { id: string; email?: string | undefined };
  isAdmin: boolean;
}

export interface PublishingCoreDeps {
  actor?: ActorContext | undefined;
  createAnonClientFn?: ((url: string, anonKey: string) => SupabaseClient) | undefined;
  createClientFn?: typeof createClient | undefined;
  fetchFn?: typeof fetch | undefined;
  sleepFn?: ((milliseconds: number) => Promise<void>) | undefined;
  nowFn?: (() => Date) | undefined;
}

function resolveSupabaseConfig(input: ServerAuthInput) {
  return getSupabasePublicConfig(
    process.env["SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"] || input.supabaseUrl,
    process.env["SUPABASE_ANON_KEY"] || process.env["VITE_SUPABASE_ANON_KEY"] || input.supabaseKey,
    { production: process.env["NODE_ENV"] === "production" },
  );
}

export async function getVerifiedActor(input: ServerAuthInput): Promise<ActorContext> {
  const { url, anonKey } = resolveSupabaseConfig(input);
  const token = (input.accessToken || "").trim();

  if (!token) {
    throw new Error("Unauthorized: Authentication session required.");
  }

  const userClient = createClient(url, anonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const { data: authData, error: authError } = await userClient.auth.getUser(token);
  if (authError || !authData?.user) {
    throw new Error("Unauthorized: Invalid or expired session.");
  }

  const authUser = { id: authData.user.id, email: authData.user.email };

  const { data: profile } = await userClient
    .from("users")
    .select("id, email, role")
    .eq("id", authUser.id)
    .maybeSingle();

  let rpcIsAdmin = false;
  try {
    const { data: rpcFlag } = await userClient.rpc("is_admin");
    rpcIsAdmin = rpcFlag === true;
  } catch {
    rpcIsAdmin = false;
  }

  const emailLower = (profile?.email || authUser.email || "").toLowerCase();
  const isAdmin =
    profile?.role?.toUpperCase() === "ADMIN" || rpcIsAdmin;

  const serviceKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  const dbClient = serviceKey
    ? createClient(url, serviceKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
      })
    : userClient;

  return {
    url,
    anonKey,
    userClient,
    dbClient,
    authUser,
    isAdmin,
  };
}

function isMissingColumnError(error: any): boolean {
  const code = error?.code || "";
  const msg = String(error?.message || "");
  return (
    code === "42703" ||
    code === "PGRST204" ||
    msg.includes("Could not find") ||
    msg.includes("does not exist")
  );
}

function validateInvitationForPublish(inv: any, snapshot?: any) {
  const coupleNames = String(
    snapshot?.couple_names ?? inv?.couple_names ?? "",
  ).trim();
  const slug = String(snapshot?.slug ?? inv?.slug ?? "").trim();
  const templateId = String(
    snapshot?.template_id ?? inv?.template_id ?? "",
  ).trim();

  if (!coupleNames || coupleNames.toLowerCase() === "untitled") {
    throw new Error("Please set the couple names before publishing.");
  }
  if (
    coupleNames.toLowerCase() === "new couple" ||
    /^couple [a-z0-9_-]*$/i.test(coupleNames)
  ) {
    throw new Error("Please replace the placeholder couple names before publishing.");
  }
  if (!slug || !/^[a-z0-9_-]+$/i.test(slug)) {
    throw new Error("Please configure a valid invitation URL slug before publishing.");
  }
  if (!templateId) {
    throw new Error("Please select a template before publishing.");
  }

  return {
    couple_names: coupleNames,
    slug,
    template_id: templateId,
    content: snapshot?.content ?? inv?.content ?? {},
  };
}

function resolveDeployOrigin(passedOrigin?: string): string {
  const vercelProdUrl = process.env["VERCEL_PROJECT_PRODUCTION_URL"];
  const vercelUrl = process.env["VERCEL_URL"];
  const candidates = [
    process.env["PUBLIC_SITE_URL"],
    process.env["SITE_URL"],
    process.env["VITE_PUBLIC_SITE_URL"],
    passedOrigin,
    vercelProdUrl ? `https://${vercelProdUrl}` : "",
    vercelUrl ? `https://${vercelUrl}` : "",
    DEFAULT_PRODUCTION_ORIGIN,
  ];

  for (const candidate of candidates) {
    const cleaned = (candidate || "").trim().replace(/\/+$/, "");
    if (
      cleaned &&
      /^https?:\/\/[^/\s]+/i.test(cleaned) &&
      !isLocalOrigin(cleaned)
    ) {
      return cleaned;
    }
  }

  return DEFAULT_PRODUCTION_ORIGIN;
}

async function createSafeNotification(
  client: SupabaseClient,
  payload: {
    user_id: string;
    title: string;
    message: string;
    type?: string;
    link?: string;
  },
) {
  try {
    const { error } = await client.from("notifications").insert([
      {
        user_id: payload.user_id,
        title: payload.title,
        message: payload.message,
        type: payload.type || "INFO",
        link: payload.link,
        read: false,
      },
    ]);

    if (error && isMissingColumnError(error)) {
      await client.from("notifications").insert([
        {
          user_id: payload.user_id,
          title: payload.title,
          message: payload.message,
          type: payload.type || "INFO",
          read: false,
        },
      ]);
    }
  } catch (err) {
    console.warn("[publishing] non-blocking notification failure:", err);
  }
}

export async function submitPublishRequestCore(
  data: ServerAuthInput & {
    invitationId: string;
    invitationSnapshot?: {
      id?: string;
      client_id?: string;
      slug?: string;
      couple_names?: string;
      template_id?: string;
      content?: any;
    };
  },
  deps?: PublishingCoreDeps,
) {
  const actor = deps?.actor || (await getVerifiedActor(data));
  const invitationId = String(data.invitationId || "").trim();
  if (!invitationId) {
    throw new Error("Invitation ID is required to submit a publish request.");
  }

  // 1. Load existing invitation or safely materialize a validated draft owned by actor
  let { data: existingInv, error: invFetchError } = await actor.dbClient
    .from("invitations")
    .select("*")
    .eq("id", invitationId)
    .maybeSingle();

  if (invFetchError) {
    throw new Error(`Failed to load invitation: ${invFetchError.message}`);
  }

  if (!existingInv) {
    const snap = data.invitationSnapshot;
    if (!snap) {
      throw new Error("Invitation not found.");
    }
    if (snap.client_id && snap.client_id !== actor.authUser.id && !actor.isAdmin) {
      throw new Error("Forbidden: You can only publish your own invitations.");
    }
    const validated = validateInvitationForPublish(null, snap);
    const { data: insertedInv, error: insertInvErr } = await actor.dbClient
      .from("invitations")
      .insert([
        {
          id: invitationId,
          client_id: snap.client_id || actor.authUser.id,
          slug: validated.slug,
          couple_names: validated.couple_names,
          template_id: validated.template_id,
          content: validated.content,
          status: "Draft",
        },
      ])
      .select("*")
      .single();

    if (insertInvErr || !insertedInv) {
      throw new Error(
        `Failed to save invitation draft: ${insertInvErr?.message || "Unknown error"}`,
      );
    }
    existingInv = insertedInv;
  }

  // 2. Ownership verification
  if (existingInv.client_id !== actor.authUser.id && !actor.isAdmin) {
    throw new Error("Forbidden: You can only publish your own invitations.");
  }

  // 3. Validate invitation fields before transition
  const validated = validateInvitationForPublish(
    existingInv,
    data.invitationSnapshot,
  );

  // 4. Inspect existing deployment requests & deployments to prevent duplicates
  const { data: reqRows, error: reqErr } = await actor.dbClient
    .from("deployment_requests")
    .select("*")
    .eq("invitation_id", invitationId)
    .order("created_at", { ascending: false })
    .limit(5);

  if (reqErr) {
    throw new Error(`Failed to inspect existing publishing requests: ${reqErr.message}`);
  }

  const { data: depRows } = await actor.dbClient
    .from("deployments")
    .select("*")
    .eq("invitation_id", invitationId)
    .order("created_at", { ascending: false })
    .limit(3);

  const latestRequest = reqRows?.[0] || null;
  const latestDeployment = depRows?.[0] || null;
  const pendingReq = reqRows?.find((r: any) => r.status === "PENDING") || null;

  // 5. Save latest content/metadata while strictly enforcing DB status = Ready (PENDING_APPROVAL)
  const { data: updatedInv, error: updateInvErr } = await actor.dbClient
    .from("invitations")
    .update({
      couple_names: validated.couple_names,
      slug: validated.slug,
      template_id: validated.template_id,
      content: validated.content,
      status: pendingReq || latestRequest?.status === "PENDING" ? "Ready" : existingInv.status,
      updated_at: new Date().toISOString(),
    })
    .eq("id", invitationId)
    .select("*")
    .single();

  if (updateInvErr) {
    throw new Error(`Failed to persist invitation before publish: ${updateInvErr.message}`);
  }

  // Duplicate click guard: return existing pending request idempotently
  if (pendingReq) {
    console.info("[publishing] duplicate_publish_prevented", {
      invitationId,
      requestId: pendingReq.id,
      actorId: actor.authUser.id,
    });
    return {
      ok: true,
      deduplicated: true,
      invitation: updatedInv,
      request: pendingReq,
      summary: resolvePublishingStatus(updatedInv, pendingReq, null),
    };
  }

  if (latestDeployment?.status === "INITIALIZING") {
    throw new Error("Deployment is already in progress for this invitation.");
  }

  const activeSummary = resolvePublishingStatus(
    updatedInv,
    latestRequest,
    latestDeployment,
  );

  if (activeSummary.state === "PUBLISHED") {
    throw new Error("This invitation is already published and live.");
  }
  if (activeSummary.state === "APPROVED") {
    throw new Error("This invitation is already approved and queued for deployment.");
  }

  // Transition invitation status to Ready (canonical PENDING_APPROVAL) BEFORE inserting request
  const { data: readyInv, error: readyErr } = await actor.dbClient
    .from("invitations")
    .update({
      status: "Ready",
      updated_at: new Date().toISOString(),
    })
    .eq("id", invitationId)
    .select("*")
    .single();

  if (readyErr) {
    throw new Error(`Failed to update invitation status: ${readyErr.message}`);
  }

  // Create single PENDING request (race-safe on unique_pending_deployment_request 23505)
  const { data: insertedReq, error: insertReqErr } = await actor.dbClient
    .from("deployment_requests")
    .insert([
      {
        invitation_id: invitationId,
        requested_by: existingInv.client_id || actor.authUser.id,
        status: "PENDING",
      },
    ])
    .select("*")
    .single();

  if (insertReqErr) {
    if (insertReqErr.code === "23505") {
      const { data: existingPending } = await actor.dbClient
        .from("deployment_requests")
        .select("*")
        .eq("invitation_id", invitationId)
        .eq("status", "PENDING")
        .maybeSingle();

      if (existingPending) {
        return {
          ok: true,
          deduplicated: true,
          invitation: readyInv,
          request: existingPending,
          summary: resolvePublishingStatus(readyInv, existingPending, null),
        };
      }
    }
    throw new Error(`Failed to submit publishing request: ${insertReqErr.message}`);
  }

  console.info("[publishing] submit_publish_request_created", {
    invitationId,
    requestId: insertedReq.id,
    actorId: actor.authUser.id,
  });

  return {
    ok: true,
    deduplicated: false,
    invitation: readyInv,
    request: insertedReq,
    summary: resolvePublishingStatus(readyInv, insertedReq, null),
  };
}

export async function approveAndDeployCore(
  data: ServerAuthInput & {
    invitationId: string;
    requestId?: string;
    durationDays?: number;
    origin?: string;
    verifyUrlOverride?: string;
  },
  deps?: PublishingCoreDeps,
) {
  const httpFetch = deps?.fetchFn || fetch;
  const sleep = deps?.sleepFn || ((milliseconds: number) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)));

  // 1. Strict admin verification on backend
  const actor = deps?.actor || (await getVerifiedActor(data));
  if (!actor.isAdmin) {
    console.warn("[publishing] unauthorized_admin_approve_attempt", {
      actorId: actor.authUser.id,
      email: actor.authUser.email,
      invitationId: data.invitationId,
    });
    throw new Error(
      "Forbidden: Only authorized administrators can approve and deploy invitations.",
    );
  }

  if (!deps?.actor && !process.env["SUPABASE_SERVICE_ROLE_KEY"]) {
    const { data: rpcAdminFlag, error: rpcAdminErr } =
      await actor.userClient.rpc("is_admin");
    if (rpcAdminErr || rpcAdminFlag !== true) {
      console.error("[publishing] admin_rls_mismatch", {
        actorId: actor.authUser.id,
        email: actor.authUser.email,
        rpcAdminFlag,
        rpcAdminErr: rpcAdminErr?.message,
      });
      throw new Error(
        "Database admin RLS check failed: public.is_admin() returned false and SUPABASE_SERVICE_ROLE_KEY is not configured. Run supabase/migrations/20261214000001_repair_publishing_workflow.sql in Supabase SQL Editor (or run UPDATE public.users SET role = 'ADMIN' WHERE email = '" +
          (actor.authUser.email || "admin@candyinvito.com") +
          "').",
      );
    }
  }

  const invitationId = String(data.invitationId || "").trim();
  if (!invitationId) {
    throw new Error("Invitation ID is required.");
  }

  const durationDays = Math.max(1, Number(data.durationDays || 90));

  // 2. Load invitation & deployment request
  const { data: inv, error: invErr } = await actor.dbClient
    .from("invitations")
    .select("*")
    .eq("id", invitationId)
    .maybeSingle();

  if (invErr || !inv) {
    throw new Error(invErr?.message || "Invitation not found.");
  }

  let reqRow: any = null;
  if (data.requestId) {
    const { data: specificReq, error: reqFetchErr } = await actor.dbClient
      .from("deployment_requests")
      .select("*")
      .eq("id", data.requestId)
      .eq("invitation_id", invitationId)
      .maybeSingle();
    if (reqFetchErr) throw new Error(reqFetchErr.message);
    reqRow = specificReq;
  } else {
    const { data: latestReq, error: reqFetchErr } = await actor.dbClient
      .from("deployment_requests")
      .select("*")
      .eq("invitation_id", invitationId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (reqFetchErr) throw new Error(reqFetchErr.message);
    reqRow = latestReq;
  }

  const { data: latestDeps } = await actor.dbClient
    .from("deployments")
    .select("*")
    .eq("invitation_id", invitationId)
    .order("created_at", { ascending: false })
    .limit(3);

  const latestDep = latestDeps?.[0] || null;

  const reqOrDepExp = latestDep?.expires_at || reqRow?.expires_at;
  const isExpiredDeployment = Boolean(
    reqOrDepExp && new Date(reqOrDepExp).getTime() <= Date.now(),
  );

  // 3. Safeguard checks: no rejected deployment, no duplicate concurrent deployment, no accidental re-deploy
  if (reqRow?.status === "REJECTED") {
    throw new Error(
      "Cannot deploy a rejected request. The client must edit and resubmit.",
    );
  }
  if (latestDep?.status === "INITIALIZING") {
    throw new Error(
      "A deployment is already in progress for this invitation.",
    );
  }
  if (reqRow?.status === "HOSTED" && !isExpiredDeployment) {
    throw new Error(
      "This request has already been deployed and is currently live.",
    );
  }

  // Ensure there is a deployment_requests audit row even for direct admin host actions
  if (!reqRow) {
    const { data: createdAuditReq, error: createAuditErr } = await actor.dbClient
      .from("deployment_requests")
      .insert([
        {
          invitation_id: invitationId,
          requested_by: inv.client_id,
          status: "PENDING",
        },
      ])
      .select("*")
      .single();

    if (createAuditErr || !createdAuditReq) {
      throw new Error(
        `Failed to initialize deployment request record: ${createAuditErr?.message || "Unknown error"}`,
      );
    }
    reqRow = createdAuditReq;
  }

  if (
    reqRow.status !== "PENDING" &&
    reqRow.status !== "APPROVED" &&
    !(reqRow.status === "HOSTED" && isExpiredDeployment)
  ) {
    throw new Error(
      `Request status '${reqRow.status}' cannot be approved or deployed.`,
    );
  }

  const nowIso = new Date().toISOString();
  const expiresAtIso = new Date(
    Date.now() + durationDays * 24 * 60 * 60 * 1000,
  ).toISOString();

  let deploymentRow: any = null;
  let publicUrl = "";
  const previousInvStatus = inv.status || "Ready";

  try {
    const origin = resolveDeployOrigin(data.origin);
    if (!inv.slug) {
      throw new Error("Invitation slug is missing; cannot compute public URL.");
    }
    publicUrl = buildPublicInvitationUrl(inv.slug, origin) || "";
    if (!publicUrl) {
      throw new Error("Failed to construct public invitation URL.");
    }

    // 4. Transition request -> APPROVED and record deployments -> INITIALIZING (PROCESSING)
    const { data: approvedReq, error: approveErr } = await actor.dbClient
      .from("deployment_requests")
      .update({
        status: "APPROVED",
        reviewed_by: actor.authUser.id,
        reviewed_at: nowIso,
        rejection_reason: null,
        expires_at: expiresAtIso,
      })
      .eq("id", reqRow.id)
      .select("*")
      .single();

    if (approveErr || !approvedReq) {
      throw new Error(
        `Failed to approve deployment request: ${approveErr?.message || "Unknown error"}`,
      );
    }
    reqRow = approvedReq;

    const { data: createdDep, error: depInsertErr } = await actor.dbClient
      .from("deployments")
      .insert([
        {
          invitation_id: invitationId,
          deployment_request_id: reqRow.id,
          public_url: publicUrl,
          status: "INITIALIZING",
          duration_days: durationDays,
        },
      ])
      .select("*")
      .single();

    if (depInsertErr || !createdDep) {
      throw new Error(
        `Failed to initialize hosting deployment record: ${depInsertErr?.message || "Unknown error"}`,
      );
    }
    deploymentRow = createdDep;

    console.info("[publishing] deployment_started", {
      invitationId,
      requestId: reqRow.id,
      deploymentId: deploymentRow.id,
      publicUrl,
    });

    // 5. Trigger optional Vercel Deploy Hook (server-only env var) if configured
    let vercelDeploymentId: string | null = null;
    const vercelHookUrl = process.env["VERCEL_DEPLOY_HOOK_URL"];
    if (vercelHookUrl) {
      const hookRes = await httpFetch(vercelHookUrl, {
        method: "POST",
        signal: AbortSignal.timeout(15000),
      });
      if (!hookRes.ok) {
        throw new Error(
          `Hosting deploy hook returned HTTP ${hookRes.status}.`,
        );
      }
      try {
        const hookBody = (await hookRes.json()) as any;
        vercelDeploymentId = hookBody?.job?.id || null;
      } catch {
        vercelDeploymentId = null;
      }
    }

    // 6. Activate LIVE/PUBLISHED only after the approval trigger completes
    const { error: liveDepErr } = await actor.dbClient
      .from("deployments")
      .update({
        status: "LIVE",
        live_from: nowIso,
        expires_at: expiresAtIso,
        vercel_deployment_id: vercelDeploymentId,
      })
      .eq("id", deploymentRow.id);
    if (liveDepErr) {
      throw new Error(`Failed to mark deployment live: ${liveDepErr.message}`);
    }

    const { error: publishedInvErr } = await actor.dbClient
      .from("invitations")
      .update({ status: "Published", updated_at: nowIso })
      .eq("id", invitationId);
    if (publishedInvErr) {
      throw new Error(`Failed to mark invitation published: ${publishedInvErr.message}`);
    }

    // 7. Poll the real public route after activation and verify it contains the invitation identity
    const verifyTarget = data.verifyUrlOverride || publicUrl;
    let routeVerified = false;
    let routeStatus = 0;
    let lastRouteError = "";
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const routeRes = await httpFetch(verifyTarget, {
          method: "GET",
          headers: {
            Accept: "text/html,application/xhtml+xml",
            "User-Agent": "CandyInvito-Deployment-Verifier/1.0",
          },
          signal: AbortSignal.timeout(12000),
        });
        routeStatus = routeRes.status;
        if (routeRes.ok) {
          const html = await routeRes.text();
          if (
            html &&
            html.length >= 50 &&
            html.includes(`data-candyinvito-invitation="${inv.slug}"`)
          ) {
            routeVerified = true;
            break;
          }
          lastRouteError = "Public route did not render this invitation";
        } else {
          lastRouteError =
            routeRes.status === 404
              ? "HTTP 404; confirm the deployed app serves the /i/:slug route at this public origin"
              : `HTTP ${routeRes.status}`;
        }
      } catch (routeErr: any) {
        lastRouteError = routeErr?.message || "Route request failed";
      }
      if (attempt < 5) {
        await sleep(5000);
      }
    }

    if (!routeVerified) {
      throw new Error(
        `Hosted route verification failed: GET ${verifyTarget} returned ${routeStatus || "no HTTP status"}${lastRouteError ? ` (${lastRouteError})` : ""}.`,
      );
    }

    // 8. Verify public database visibility after the route is live
    const anonClient = deps?.createAnonClientFn
      ? deps.createAnonClientFn(actor.url, actor.anonKey)
      : createClient(actor.url, actor.anonKey, {
          auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false,
          },
        });
    const { data: anonInv, error: anonInvErr } = await anonClient
      .from("invitations")
      .select("id, slug, status")
      .eq("id", invitationId)
      .maybeSingle();

    if (anonInvErr || !anonInv || anonInv.id !== invitationId) {
      throw new Error(
        `Public database visibility verification failed: ${anonInvErr?.message || "Invitation not readable by public guests"}`,
      );
    }

    // 9. All verification checks passed -> finalize request as HOSTED
    const { data: hostedReq, error: hostErr } = await actor.dbClient
      .from("deployment_requests")
      .update({
        status: "HOSTED",
        hosted_at: nowIso,
        expires_at: expiresAtIso,
        reviewed_by: actor.authUser.id,
        reviewed_at: nowIso,
        rejection_reason: null,
      })
      .eq("id", reqRow.id)
      .select("*")
      .single();

    if (hostErr || !hostedReq) {
      throw new Error(
        `Failed to finalize hosted deployment request: ${hostErr?.message || "Unknown error"}`,
      );
    }

    const { data: finalInv } = await actor.dbClient
      .from("invitations")
      .select("*")
      .eq("id", invitationId)
      .single();

    const { data: finalDep } = await actor.dbClient
      .from("deployments")
      .select("*")
      .eq("id", deploymentRow.id)
      .single();

    await createSafeNotification(actor.dbClient, {
      user_id: inv.client_id,
      title: "Invitation Published & Live",
      message: `Congratulations! Your invitation "${inv.couple_names}" is now live at ${publicUrl}`,
      type: "HOSTED",
      link: publicUrl,
    });

    console.info("[publishing] deployment_succeeded", {
      invitationId,
      requestId: hostedReq.id,
      deploymentId: deploymentRow.id,
      publicUrl,
    });

    return {
      ok: true,
      publicUrl,
      invitation: finalInv || { ...inv, status: "Published" },
      request: hostedReq,
      deployment: finalDep || { ...deploymentRow, status: "LIVE" },
      summary: resolvePublishingStatus(finalInv || inv, hostedReq, finalDep, origin),
    };
  } catch (err: any) {
    const rawErrorMessage =
      err?.message || "Deployment verification failed unexpectedly.";
    const needsMigrationHint =
      /row-level security|permission denied|42501|not publicly readable|is_invitation_published_and_live/i.test(
        rawErrorMessage,
      );
    const errorMessage = needsMigrationHint
      ? `${rawErrorMessage} (Action required: run supabase/migrations/20261214000001_repair_publishing_workflow.sql in Supabase SQL Editor or set SUPABASE_SERVICE_ROLE_KEY.)`
      : rawErrorMessage;
    console.error("[publishing] deployment_failed", {
      invitationId,
      requestId: reqRow?.id,
      deploymentId: deploymentRow?.id,
      error: errorMessage,
    });

    // Strict rollback: NEVER leave invitation marked Published when deployment fails
    const safeRollbackStatus =
      previousInvStatus === "Published" ? "Ready" : previousInvStatus || "Ready";

    try {
      await actor.dbClient
        .from("invitations")
        .update({
          status: safeRollbackStatus,
          updated_at: new Date().toISOString(),
        })
        .eq("id", invitationId);
    } catch (rollbackInvErr) {
      console.error("[publishing] rollback_invitation_failed", rollbackInvErr);
    }

    if (deploymentRow?.id) {
      try {
        await actor.dbClient
          .from("deployments")
          .update({ status: "ERROR" })
          .eq("id", deploymentRow.id);
      } catch (rollbackDepErr) {
        console.error("[publishing] rollback_deployment_failed", rollbackDepErr);
      }
    }

    if (reqRow?.id) {
      try {
        await actor.dbClient
          .from("deployment_requests")
          .update({
            status: "APPROVED",
            rejection_reason: `${DEPLOYMENT_FAILED_PREFIX}${errorMessage}`.slice(0, 500),
            reviewed_by: actor.authUser.id,
            reviewed_at: new Date().toISOString(),
          })
          .eq("id", reqRow.id);
      } catch (rollbackReqErr) {
        console.error("[publishing] rollback_request_failed", rollbackReqErr);
      }
    }

    return {
      ok: false,
      state: "DEPLOYMENT_FAILED" as const,
      error: errorMessage,
      publicUrl: null,
    };
  }
}

export async function rejectDeploymentRequestCore(
  data: ServerAuthInput & {
    requestId: string;
    invitationId: string;
    rejectionReason: string;
  },
  deps?: PublishingCoreDeps,
) {
  const actor = deps?.actor || (await getVerifiedActor(data));
  if (!actor.isAdmin) {
    console.warn("[publishing] unauthorized_admin_reject_attempt", {
      actorId: actor.authUser.id,
      requestId: data.requestId,
    });
    throw new Error(
      "Forbidden: Only authorized administrators can reject publishing requests.",
    );
  }

  const requestId = String(data.requestId || "").trim();
  const invitationId = String(data.invitationId || "").trim();
  const reason = String(data.rejectionReason || "").trim();

  if (!requestId || !invitationId) {
    throw new Error("Request ID and Invitation ID are required.");
  }
  if (!reason) {
    throw new Error("A rejection reason is required.");
  }

  const { data: existingReq, error: reqFetchErr } = await actor.dbClient
    .from("deployment_requests")
    .select("*")
    .eq("id", requestId)
    .maybeSingle();

  if (reqFetchErr || !existingReq) {
    throw new Error(reqFetchErr?.message || "Deployment request not found.");
  }
  if (existingReq.status === "HOSTED") {
    throw new Error(
      "Cannot reject a hosted invitation. Use Delete Hosted Invitation instead.",
    );
  }

  const nowIso = new Date().toISOString();
  const { data: rejectedReq, error: rejectErr } = await actor.dbClient
    .from("deployment_requests")
    .update({
      status: "REJECTED",
      rejection_reason: reason,
      reviewed_by: actor.authUser.id,
      reviewed_at: nowIso,
    })
    .eq("id", requestId)
    .select("*")
    .single();

  if (rejectErr || !rejectedReq) {
    throw new Error(`Failed to reject request: ${rejectErr?.message || "Unknown error"}`);
  }

  // Revert invitation to Draft so owner can edit and resubmit
  const { data: revertedInv, error: invRevertErr } = await actor.dbClient
    .from("invitations")
    .update({
      status: "Draft",
      updated_at: nowIso,
    })
    .eq("id", invitationId)
    .select("*")
    .single();

  if (invRevertErr) {
    throw new Error(`Request rejected, but failed to unlock invitation draft: ${invRevertErr.message}`);
  }

  await createSafeNotification(actor.dbClient, {
    user_id: revertedInv.client_id,
    title: "Publishing Request Returned for Updates",
    message: `Your publishing request for "${revertedInv.couple_names}" requires updates: ${reason}`,
    type: "REJECTED",
    link: `/client/builder/${revertedInv.slug}`,
  });

  console.info("[publishing] request_rejected", {
    requestId,
    invitationId,
    adminId: actor.authUser.id,
  });

  return {
    ok: true,
    request: rejectedReq,
    invitation: revertedInv,
    summary: resolvePublishingStatus(revertedInv, rejectedReq, null),
  };
}

export async function deleteDeploymentCore(
  data: ServerAuthInput & {
    invitationId: string;
    requestId?: string;
  },
  deps?: PublishingCoreDeps,
) {
  const actor = deps?.actor || (await getVerifiedActor(data));
  const invitationId = String(data.invitationId || "").trim();
  if (!invitationId) {
    throw new Error("Invitation ID is required.");
  }

  const { data: inv, error: invErr } = await actor.dbClient
    .from("invitations")
    .select("id, client_id")
    .eq("id", invitationId)
    .maybeSingle();

  if (invErr || !inv) {
    throw new Error(invErr?.message || "Invitation not found.");
  }

  if (!actor.isAdmin && inv.client_id !== actor.authUser.id) {
    throw new Error(
      "Forbidden: You can only delete deployments for your own invitations.",
    );
  }

  const { error: depDeleteErr } = await actor.dbClient
    .from("deployments")
    .delete()
    .eq("invitation_id", invitationId)
    .select("id");

  if (depDeleteErr) {
    throw new Error(`Failed to delete deployments: ${depDeleteErr.message}`);
  }

  if (data.requestId) {
    const { error: reqDeleteErr, data: deletedReqs } = await actor.dbClient
      .from("deployment_requests")
      .delete()
      .eq("id", data.requestId)
      .select("id");

    if (reqDeleteErr) {
      throw new Error(`Failed to delete deployment request: ${reqDeleteErr.message}`);
    }
    if (!deletedReqs || deletedReqs.length === 0) {
      throw new Error("Deployment request could not be deleted. It may be protected by database permissions.");
    }
  } else {
    const { error: reqDeleteErr } = await actor.dbClient
      .from("deployment_requests")
      .delete()
      .eq("invitation_id", invitationId)
      .select("id");

    if (reqDeleteErr) {
      throw new Error(`Failed to delete deployment requests: ${reqDeleteErr.message}`);
    }
  }

  const { error: revertErr } = await actor.dbClient
    .from("invitations")
    .update({
      status: "Draft",
      updated_at: new Date().toISOString(),
    })
    .eq("id", invitationId);

  if (revertErr) {
    throw new Error(`Deployment deleted, but failed to reset invitation status: ${revertErr.message}`);
  }

  console.info("[publishing] deployment_deleted", {
    invitationId,
    requestId: data.requestId,
    actorId: actor.authUser.id,
  });

  return { ok: true };
}

export async function submitRsvpCore(
  data: ServerAuthInput & {
    invitationId: string;
    guestName: string;
    status?: "ATTENDING" | "DECLINED" | "NOT_ATTENDING" | "PENDING";
    email?: string;
    guestsCount?: number;
    message?: string;
  },
  deps?: PublishingCoreDeps,
) {
  const { url, anonKey } = resolveSupabaseConfig(data);
  const invitationId = String(data.invitationId || "").trim();
  const guestName = String(data.guestName || "").trim();
  const rsvpStatus =
    data.status === "NOT_ATTENDING"
      ? "NOT_ATTENDING"
      : data.status === "DECLINED"
        ? "NOT_ATTENDING"
        : data.status || "ATTENDING";

  if (!invitationId || !guestName) {
    throw new Error("Invitation ID and guest name are required.");
  }

  const createDbClient = deps?.createClientFn || createClient;
  const dbClient = createDbClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const { data: inv, error: invitationError } = await dbClient
    .from("invitations")
    .select("id, status")
    .eq("id", invitationId)
    .maybeSingle();

  if (invitationError) {
    throw new Error(`Failed to verify invitation: ${invitationError.message}`);
  }

  if (!inv) {
    throw new Error("Invitation not found.");
  }

  const { data: deployments, error: deploymentsError } = await dbClient
    .from("deployments")
    .select("invitation_id, status, live_from, expires_at")
    .eq("invitation_id", invitationId)
    .eq("status", "LIVE");

  if (deploymentsError) {
    throw new Error(`Failed to verify invitation deployment: ${deploymentsError.message}`);
  }

  if (
    !isInvitationPubliclyAccessible(
      inv,
      deployments || [],
      deps?.nowFn ? deps.nowFn() : new Date(),
    )
  ) {
    throw new Error("This invitation is not currently accepting guest RSVPs.");
  }

  const baseRow = {
    invitation_id: invitationId,
    guest_name: guestName,
    status: rsvpStatus,
  };

  const fullRow: Record<string, any> = {
    ...baseRow,
    attending: rsvpStatus === "ATTENDING",
    guests_count: Math.max(1, Number(data.guestsCount || 1)),
    ...(data.email ? { email: data.email } : {}),
    ...(data.message ? { message: data.message } : {}),
  };

  let { error } = await dbClient.from("rsvps").insert([fullRow]);
  if (error && isMissingColumnError(error)) {
    const retry = await dbClient.from("rsvps").insert([baseRow]);
    error = retry.error;
  }

  if (error) {
    throw new Error(`Failed to record RSVP: ${error.message}`);
  }

  console.info("[publishing] rsvp_recorded", {
    invitationId,
    rsvpStatus,
  });

  return {
    ok: true,
    rsvp: {
      id: `rsvp_${Date.now()}`,
      invitation_id: invitationId,
      guest_name: guestName,
      status: rsvpStatus,
      email: data.email || null,
      guests_count: Math.max(1, Number(data.guestsCount || 1)),
      message: data.message || null,
      created_at: new Date().toISOString(),
    },
  };
}
