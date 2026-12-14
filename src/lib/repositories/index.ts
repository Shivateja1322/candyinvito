import { supabase } from "../supabase";
import {
  mockAnalytics,
  mockClients,
  mockDeployments,
  mockInvitations,
  mockRsvps,
  mockSections,
  mockSettings,
  mockTemplates,
  mockThemes,
  mockUsers,
} from "@/lib/mock";
import type {
  AnalyticsSummary,
  Client,
  Deployment,
  Invitation,
  InvitationSection,
  Rsvp,
  Template,
  Theme,
  User,
  DeploymentRequest
} from "@/lib/types";

const LATENCY = 220;

function delay<T>(value: T, ms = LATENCY): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(structuredClone(value)), ms));
}

const db = {
  users: [...mockUsers],
  clients: [...mockClients],
  invitations: [...mockInvitations],
  sections: [...mockSections],
  templates: [...mockTemplates],
  themes: [...mockThemes],
  rsvps: [...mockRsvps],
  deployments: [...mockDeployments],
  analytics: [...mockAnalytics],
  settings: { ...mockSettings },
};

const id = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 8)}`;

export const userRepository = {
  get: async (id: string): Promise<User | null> => {
    const { data, error } = await supabase.from("users").select("*").eq("id", id).single();
    if (error) {
      console.error("userRepository.get error", error);
      return null;
    }
    return data as User;
  }
};

export const clientRepository = {
  list: () => delay(db.clients),
  get: (clientId: string) => delay(db.clients.find((c) => c.id === clientId) ?? null),
  create: (input: Omit<Client, "id" | "createdAt" | "invitationIds">) => {
    const created: Client = {
      ...input,
      id: id("c"),
    };
    db.clients = [created, ...db.clients];
    return delay(created);
  },
  update: (clientId: string, patch: Partial<Client>) => {
    db.clients = db.clients.map((c) => (c.id === clientId ? { ...c, ...patch } : c));
    return delay(db.clients.find((c) => c.id === clientId)!);
  },
  remove: (clientId: string) => {
    db.clients = db.clients.filter((c) => c.id !== clientId);
    return delay(true);
  },
};

const getLocalInvites = () => {
  try {
    return JSON.parse(localStorage.getItem('local_invitations') || '{}');
  } catch (e) {
    return {};
  }
};
const setLocalInvites = (invs: any) => {
  try {
    localStorage.setItem('local_invitations', JSON.stringify(invs));
  } catch (e) {}
};

/**
 * Normalizes a raw DB row (snake_case) to the Invitation interface (which
 * historically used camelCase). Preserves the original snake_case fields too,
 * since some code (e.g. the builder ownership check) reads client_id directly.
 */
const normalizeInvitation = (raw: any): Invitation => {
  if (!raw) return raw;
  return {
    ...raw,
    // Map DB columns → type fields
    clientId: raw.client_id ?? raw.clientId ?? "",
    client_id: raw.client_id ?? raw.clientId ?? "",
    title: raw.couple_names ?? raw.title ?? "",
    couple_names: raw.couple_names ?? raw.title ?? "",
    templateId: raw.template_id ?? raw.templateId ?? "",
    template_id: raw.template_id ?? raw.templateId ?? "",
    updated_at: raw.updated_at ?? "",
    created_at: raw.created_at ?? "",
    // Provide defaults for optional fields that may not come from DB
    themeId: raw.template_id ?? raw.templateId ?? raw.themeId ?? "",
    state: raw.state ?? "DRAFT",
    weddingDate: raw.wedding_date ?? raw.weddingDate ?? "",
    venue: raw.venue ?? "",
    city: raw.city ?? "",
    coverImage: raw.cover_image ?? raw.coverImage ?? "",
    updatedAt: raw.updated_at ?? raw.updatedAt ?? "",
    views: raw.views ?? 0,
    rsvpCount: raw.rsvp_count ?? raw.rsvpCount ?? 0,
    musicEnabled: raw.music_enabled ?? raw.musicEnabled ?? false,
    livestreamEnabled: raw.livestream_enabled ?? raw.livestreamEnabled ?? false,
    content: raw.content ?? {},
  } as Invitation;
};

export function generateSlugFromNames(names?: string): string {
  if (!names || !names.trim() || names === "New Couple" || names === "Wedding Invitation") {
    return `wedding-${crypto.randomUUID().split("-")[0]}`;
  }
  const clean = names
    .toLowerCase()
    .replace(/[&❤️+]/g, " and ")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
  
  return clean ? `${clean}-${crypto.randomUUID().split("-")[0].substring(0, 4)}` : `wedding-${crypto.randomUUID().split("-")[0]}`;
}

const VALID_INVITATION_STATUSES = new Set(["Draft", "Ready", "Published", "Archived"]);

function sanitizeInvitationDbPatch(patch: Record<string, any>): Record<string, any> {
  const dbPatch: Record<string, any> = {};

  if (patch.couple_names !== undefined) {
    dbPatch.couple_names = patch.couple_names;
  } else if (patch.title !== undefined) {
    dbPatch.couple_names = patch.title;
  }

  if (patch.template_id !== undefined) {
    dbPatch.template_id = patch.template_id;
  } else if (patch.templateId !== undefined) {
    dbPatch.template_id = patch.templateId;
  }

  if (patch.slug !== undefined) {
    dbPatch.slug = patch.slug;
  }

  if (patch.content !== undefined) {
    dbPatch.content = patch.content;
  }

  if (patch.status !== undefined) {
    const rawStatus = String(patch.status).trim();
    const matchedStatus = Array.from(VALID_INVITATION_STATUSES).find(
      (s) => s.toLowerCase() === rawStatus.toLowerCase(),
    );
    dbPatch.status = matchedStatus || "Draft";
  }

  dbPatch.updated_at = new Date().toISOString();
  return dbPatch;
}

function formatSupabaseError(error: any, fallback: string): Error {
  if (!error) return new Error(fallback);
  const code = error.code || "";
  const msg = error.message || fallback;

  if (code === "42501" || msg.toLowerCase().includes("row-level security")) {
    return new Error("Permission denied by database security policy (RLS). Please make sure you are signed in with the right account.");
  }
  if (code === "23503") {
    if (msg.includes("client_id") || msg.includes("requested_by") || msg.includes("users")) {
      return new Error("Your user profile is not registered in the database yet. Please contact admin or re-sync public.users.");
    }
    if (msg.includes("invitation_id")) {
      return new Error("Invitation record does not exist in the database yet. Please save the invitation first.");
    }
  }
  if (code === "23505") {
    if (msg.includes("unique_pending_deployment_request")) {
      return new Error("A deployment request is already pending for this invitation.");
    }
    if (msg.includes("slug")) {
      return new Error("This invitation link slug is already in use. Please choose another couple name.");
    }
  }
  return new Error(msg);
}

function updateLocalInvitationCache(invitationId: string, updatedRecord: Record<string, any>) {
  const local = getLocalInvites();
  const existingKey = Object.keys(local).find(
    (k) => local[k]?.id === invitationId || k === updatedRecord.slug,
  );
  const targetSlug = updatedRecord.slug || existingKey;
  if (existingKey && existingKey !== targetSlug) {
    delete local[existingKey];
  }
  if (targetSlug) {
    local[targetSlug] = {
      ...(existingKey ? local[existingKey] : {}),
      ...updatedRecord,
    };
    setLocalInvites(local);
  }
}

export const invitationRepository = {
  list: async (): Promise<Invitation[]> => {
    try {
      const { data, error } = await supabase.from("invitations").select("*").order("created_at", { ascending: false });
      if (!error && data) return data.map(normalizeInvitation);
    } catch (e) {}
    return Object.values(getLocalInvites()).map(normalizeInvitation);
  },
  listByClient: async (clientId: string): Promise<Invitation[]> => {
    let dbInvites: any[] = [];
    try {
      const { data, error } = await supabase
        .from("invitations")
        .select("*")
        .eq("client_id", clientId)
        .order("created_at", { ascending: false });
      if (!error && data) dbInvites = data;
    } catch (e) {}

    const dbIds = new Set(dbInvites.map((i) => i.id));
    const localOnly = Object.values(getLocalInvites()).filter(
      (i: any) => i.client_id === clientId && !dbIds.has(i.id),
    );
    return [...dbInvites, ...localOnly].map(normalizeInvitation);
  },
  get: async (id: string): Promise<Invitation | null> => {
    try {
      const { data, error } = await supabase.from("invitations").select("*").eq("id", id).maybeSingle();
      if (!error && data) return normalizeInvitation(data);
    } catch (e) {}

    const local = getLocalInvites();
    const match = Object.values(local).find((i: any) => i.id === id);
    return match ? normalizeInvitation(match) : null;
  },
  getBySlug: async (slug: string): Promise<Invitation | null> => {
    try {
      const { data, error } = await supabase.from("invitations").select("*").eq("slug", slug).maybeSingle();
      if (!error && data) return normalizeInvitation(data);
    } catch (e) {}

    const local = getLocalInvites();
    if (local[slug]) return normalizeInvitation(local[slug]);
    const bySlugField = Object.values(local).find((i: any) => i.slug === slug);
    return bySlugField ? normalizeInvitation(bySlugField) : null;
  },
  create: async (userId: string, title: string = "New Couple", templateId: string): Promise<Invitation> => {
    const slug = generateSlugFromNames(title);
    const generatedId = crypto.randomUUID();
    const dbInsertPayload = {
      id: generatedId,
      client_id: userId,
      couple_names: title,
      template_id: templateId,
      slug,
      content: {},
      status: "Draft",
    };

    try {
      const { data, error } = await supabase
        .from("invitations")
        .insert(dbInsertPayload)
        .select()
        .single();

      if (!error && data) {
        const normalized = normalizeInvitation(data);
        updateLocalInvitationCache(generatedId, normalized);
        return normalized;
      }

      if (error) {
        console.error("Supabase insert invitation error:", error);
        // Only fall back to localStorage for offline/network issues; surface real DB errors
        if (error.code && error.code !== "FETCH_ERROR") {
          throw formatSupabaseError(error, "Failed to create invitation in database.");
        }
      }
    } catch (e: any) {
      if (e?.message && !e.message.includes("Failed to fetch") && !e.message.includes("NetworkError")) {
        throw e;
      }
      console.warn("Supabase insert invitation network fallback:", e);
    }

    const fallbackPayload = {
      ...dbInsertPayload,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const local = getLocalInvites();
    local[slug] = fallbackPayload;
    setLocalInvites(local);
    return normalizeInvitation(fallbackPayload);
  },
  ensureInDatabase: async (
    invitationIdOrRecord: string | Partial<Invitation>,
    fallbackUserId?: string,
  ): Promise<Invitation> => {
    const invId = typeof invitationIdOrRecord === "string" ? invitationIdOrRecord : invitationIdOrRecord.id;
    if (!invId) throw new Error("Missing invitation ID.");

    // 1. Check if it already exists in Supabase
    const { data: existing, error: fetchErr } = await supabase
      .from("invitations")
      .select("*")
      .eq("id", invId)
      .maybeSingle();

    if (fetchErr) {
      throw formatSupabaseError(fetchErr, "Unable to verify invitation in database.");
    }
    if (existing) {
      return normalizeInvitation(existing);
    }

    // 2. Otherwise retrieve from passed record or localStorage and insert into Supabase
    const local = getLocalInvites();
    const localMatch: any = Object.values(local).find((i: any) => i.id === invId);
    const source: any =
      typeof invitationIdOrRecord === "object"
        ? { ...(localMatch || {}), ...invitationIdOrRecord }
        : localMatch;

    if (!source) {
      throw new Error("Invitation not found in database or local studio.");
    }

    const clientId = source.client_id || source.clientId || fallbackUserId;
    if (!clientId) {
      throw new Error("Missing client owner ID for invitation sync.");
    }

    const insertRow = {
      id: invId,
      client_id: clientId,
      couple_names: source.couple_names || source.title || "New Couple",
      template_id: source.template_id || source.templateId || "contemporary-noir",
      slug: source.slug || generateSlugFromNames(source.couple_names || source.title),
      content: source.content || {},
      status: VALID_INVITATION_STATUSES.has(source.status) ? source.status : "Draft",
    };

    const { data: inserted, error: insertErr } = await supabase
      .from("invitations")
      .insert(insertRow)
      .select()
      .single();

    if (insertErr) {
      throw formatSupabaseError(insertErr, "Failed to sync invitation to database.");
    }

    const normalized = normalizeInvitation(inserted);
    updateLocalInvitationCache(invId, normalized);
    return normalized;
  },
  update: async (invitationId: string, patch: Partial<Invitation>): Promise<Invitation> => {
    const updateData = sanitizeInvitationDbPatch(patch as Record<string, any>);

    const { data, error } = await supabase
      .from("invitations")
      .update(updateData)
      .eq("id", invitationId)
      .select()
      .maybeSingle();

    if (error) {
      console.error("Supabase update invitation error:", error);
      throw formatSupabaseError(error, "Failed to save invitation updates.");
    }

    if (data) {
      const normalized = normalizeInvitation(data);
      updateLocalInvitationCache(invitationId, normalized);
      return normalized;
    }

    // Row does not exist in DB yet — check if it's a local-only draft and sync it!
    const local = getLocalInvites();
    const oldSlug = Object.keys(local).find((k) => local[k]?.id === invitationId);
    if (oldSlug) {
      const merged = { ...local[oldSlug], ...updateData };
      const synced = await invitationRepository.ensureInDatabase(merged);
      if (oldSlug !== synced.slug) {
        const refreshedLocal = getLocalInvites();
        delete refreshedLocal[oldSlug];
        refreshedLocal[synced.slug] = synced;
        setLocalInvites(refreshedLocal);
      }
      return synced;
    }

    throw new Error("Invitation not found.");
  },
  remove: async (invitationId: string): Promise<boolean> => {
    try {
      // 1. Delete dependent deployment requests
      await supabase.from("deployment_requests").delete().eq("invitation_id", invitationId);
      // 2. Delete dependent rsvps
      await supabase.from("rsvps").delete().eq("invitation_id", invitationId);
      // 3. Delete the invitation itself
      const { error } = await supabase.from("invitations").delete().eq("id", invitationId);
      if (error) {
        console.error("Failed to delete invitation from Supabase:", error);
      }
    } catch (e) {
      console.error("Error in invitation remove:", e);
    }

    const local = getLocalInvites();
    const slug = Object.keys(local).find((k) => local[k].id === invitationId);
    if (slug) {
      delete local[slug];
      setLocalInvites(local);
    }
    return true;
  },
};

import { themeCapabilities } from "../../templates/TemplateRegistry";

// Convert canonical themeCapabilities into Template objects
const canonicalTemplates: Template[] = Object.values(themeCapabilities).map(theme => ({
  id: theme.id,
  slug: theme.id,
  name: theme.name,
  tagline: theme.description,
  style: theme.styleCategory,
  sections: theme.sections.map(s => s.id),
  previewImage: theme.thumbnail,
  popularity: 100,
  isPremium: false
}));

export const templateRepository = {
  list: async () => canonicalTemplates,
  get: async (templateId: string) => canonicalTemplates.find((t) => t.id === templateId) ?? null,
  getBySlug: async (slug: string) => canonicalTemplates.find((t) => t.slug === slug) ?? null,
  create: async (input: Omit<Template, "id">) => {
    throw new Error("Cannot create templates at runtime");
  },
  update: async (templateId: string, patch: Partial<Template>) => {
    throw new Error("Cannot update templates at runtime");
  },
};

export const themeRepository = {
  list: () => delay(db.themes),
  get: (themeId: string) => delay(db.themes.find((t) => t.id === themeId) ?? null),
  create: (input: Omit<Theme, "id">) => {
    const created: Theme = { ...input, id: id("th") };
    db.themes = [created, ...db.themes];
    return delay(created);
  },
};

export const rsvpRepository = {
  listByInvitation: async (invitationId: string) => {
    let dbRsvps: any[] = [];
    try {
      const { data, error } = await supabase
        .from("rsvps")
        .select("*")
        .eq("invitation_id", invitationId)
        .order("created_at", { ascending: false });
      if (!error && data) {
        dbRsvps = data;
      }
    } catch (e) {}

    let localRsvps: any[] = [];
    try {
      const stored = JSON.parse(localStorage.getItem("local_rsvps") || "[]");
      localRsvps = stored.filter(
        (r: any) => r.invitation_id === invitationId || r.invitationId === invitationId,
      );
    } catch (_) {}

    const idSet = new Set(dbRsvps.map((r) => r.id));
    const combined = [...dbRsvps];
    for (const lr of localRsvps) {
      if (!idSet.has(lr.id)) {
        combined.push(lr);
      }
    }
    return combined;
  },
  list: async () => {
    let dbRsvps: any[] = [];
    try {
      const { data, error } = await supabase
        .from("rsvps")
        .select("*, invitation:invitations(couple_names, slug)")
        .order("created_at", { ascending: false });
      if (!error && data) {
        dbRsvps = data;
      }
    } catch (e) {}

    let localRsvps: any[] = [];
    try {
      localRsvps = JSON.parse(localStorage.getItem("local_rsvps") || "[]");
    } catch (_) {}

    const idSet = new Set(dbRsvps.map((r) => r.id));
    const combined = [...dbRsvps];
    for (const lr of localRsvps) {
      if (!idSet.has(lr.id)) {
        combined.push(lr);
      }
    }
    return combined;
  },
  create: async (input: any) => {
    const invitationId = input.invitation_id || input.invitationId || "";
    const guestName = input.guest_name || input.guestName || input.name || "Guest";
    const email = input.email || "";
    const isAttending =
      input.attending === "YES" ||
      input.attending === true ||
      input.status === "ATTENDING" ||
      input.status === "YES";
    const status = isAttending ? "ATTENDING" : "NOT_ATTENDING";
    const guestsCount =
      input.guests_count !== undefined
        ? Number(input.guests_count)
        : input.guestCount !== undefined
          ? Number(input.guestCount)
          : input.guests !== undefined
            ? Number(input.guests)
            : isAttending ? 1 : 0;
    const message = input.message || input.dietaryRestrictions || "";

    const fullRow: Record<string, any> = {
      invitation_id: invitationId,
      guest_name: guestName,
      email: email,
      status: status,
      guests_count: guestsCount,
      message: message,
    };

    let insertedData: any = null;

    try {
      let attemptRow: Record<string, any> = { ...fullRow };
      for (let attempt = 0; attempt < 4; attempt++) {
        const { data, error } = await supabase.from("rsvps").insert(attemptRow).select().single();
        if (!error && data) {
          insertedData = data;
          break;
        }
        if (error) {
          console.warn("Supabase RSVP insert warning:", error);
          const msg = error.message || "";
          // Retry without missing schema columns (e.g. legacy rsvps table)
          if (error.code === "42703" || error.code === "PGRST204" || msg.includes("does not exist")) {
            let stripped = false;
            for (const optionalKey of ["email", "guests_count", "message"]) {
              if (msg.includes(optionalKey) && optionalKey in attemptRow) {
                delete attemptRow[optionalKey];
                stripped = true;
              }
            }
            if (!stripped) {
              attemptRow = {
                invitation_id: invitationId,
                guest_name: guestName,
                status: status,
              };
            }
            continue;
          }
          break;
        }
      }
    } catch (e) {
      console.warn("Supabase RSVP insert exception:", e);
    }

    // Always store a backup copy in local storage cache
    const finalRecord = insertedData || {
      id: crypto.randomUUID(),
      created_at: new Date().toISOString(),
      ...fullRow,
      attending: isAttending ? "YES" : "NO",
    };

    try {
      const localRsvps = JSON.parse(localStorage.getItem("local_rsvps") || "[]");
      localRsvps.unshift(finalRecord);
      localStorage.setItem("local_rsvps", JSON.stringify(localRsvps));
    } catch (_) {}

    return finalRecord;
  },
};

export const deploymentRepository = {
  list: () => delay(db.deployments),
  listByInvitation: (invitationId: string) =>
    delay(db.deployments.filter((d) => d.invitationId === invitationId)),
  request: (invitationId: string, requestedBy: string) => {
    const created: Deployment = {
      id: id("d"),
      invitationId,
      requestedBy,
      requestedAt: new Date().toISOString(),
      state: "PENDING_REVIEW",
      durationDays: null,
      liveFrom: null,
      expiresAt: null,
      reviewNote: null,
    } as any;
    db.deployments = [created, ...db.deployments];
    return delay(created);
  },
  review: (
    deploymentId: string,
    decision: { approved: boolean; durationDays?: number; note?: string },
  ) => {
    db.deployments = db.deployments.map((d) =>
      d.id === deploymentId
        ? {
            ...d,
            state: decision.approved ? "LIVE" : "REJECTED",
            durationDays: decision.durationDays ?? d.durationDays,
            liveFrom: decision.approved ? new Date().toISOString() : null,
            reviewNote: decision.note ?? null,
          } as any
        : d,
    );
    return delay(db.deployments.find((d) => d.id === deploymentId)!);
  },
};

export const deploymentRequestRepository = {
  list: async (userId?: string) => {
    let query = supabase.from("deployment_requests").select("*").order("created_at", { ascending: false });
    if (userId) {
      query = query.eq("requested_by", userId);
    }
    const { data, error } = await query;
    if (error) {
      console.error("deployment_requests error", error);
      throw formatSupabaseError(error, "Failed to load deployment requests.");
    }
    return data as DeploymentRequest[];
  },
  create: async (data: Partial<DeploymentRequest>) => {
    const { data: created, error } = await supabase
      .from("deployment_requests")
      .insert(data)
      .select()
      .single();
    if (error) throw formatSupabaseError(error, "Failed to create deployment request.");
    return created as DeploymentRequest;
  },
  request: async (
    invitationId: string,
    userId: string,
    invitationRecord?: Partial<Invitation>,
  ) => {
    // 1. Ensure the invitation is saved/synced in Supabase before creating a deployment request
    await invitationRepository.ensureInDatabase(invitationRecord || invitationId, userId);

    // 2. Check existing requests for this invitation
    const { data: existingList, error: existingErr } = await supabase
      .from("deployment_requests")
      .select("*")
      .eq("invitation_id", invitationId)
      .order("created_at", { ascending: false });

    if (existingErr) {
      throw formatSupabaseError(existingErr, "Failed to check existing deployment requests.");
    }

    const activePending = (existingList || []).find((r: any) => r.status === "PENDING");
    if (activePending) {
      throw new Error("A deployment request is already pending for this invitation.");
    }

    const activeHosted = (existingList || []).find((r: any) => r.status === "HOSTED");
    if (activeHosted) {
      throw new Error("This invitation is already hosted and live.");
    }

    const activeApproved = (existingList || []).find((r: any) => r.status === "APPROVED");
    if (activeApproved) {
      throw new Error("This deployment request is already approved and awaiting admin hosting.");
    }

    // 3. Create the PENDING deployment request for admin review
    const { data, error } = await supabase
      .from("deployment_requests")
      .insert({
        invitation_id: invitationId,
        requested_by: userId,
        status: "PENDING",
      })
      .select()
      .single();
    if (error) {
      throw formatSupabaseError(error, "Failed to submit deployment request.");
    }
    return data as DeploymentRequest;
  },
  updateStatus: async (
    requestId: string,
    status: "APPROVED" | "REJECTED" | "HOSTED",
    reviewedBy: string,
    rejectionReason?: string,
    additionalData?: any,
  ) => {
    const patch: any = {
      status,
      reviewed_by: reviewedBy || null,
      reviewed_at: new Date().toISOString(),
      ...(additionalData || {}),
    };
    if (rejectionReason) patch.rejection_reason = rejectionReason;
    const { data, error } = await supabase
      .from("deployment_requests")
      .update(patch)
      .eq("id", requestId)
      .select()
      .single();
    if (error) throw formatSupabaseError(error, `Failed to update deployment status to ${status}.`);
    return data as DeploymentRequest;
  },
  hostInvitationDirect: async (
    invitation: Invitation,
    adminUserId: string,
    durationDays: number = 30,
  ) => {
    const hostedAt = new Date();
    const expiresAt = new Date(hostedAt.getTime() + durationDays * 24 * 60 * 60 * 1000);

    // Check if any deployment request exists for this invitation
    const { data: existingList, error: fetchErr } = await supabase
      .from("deployment_requests")
      .select("*")
      .eq("invitation_id", invitation.id)
      .order("created_at", { ascending: false });

    if (fetchErr) {
      throw formatSupabaseError(fetchErr, "Failed to inspect deployment requests.");
    }

    let resultReq: DeploymentRequest;
    const targetReq =
      (existingList || []).find((r: any) => r.status === "HOSTED") ||
      (existingList || []).find((r: any) => r.status === "APPROVED") ||
      (existingList || []).find((r: any) => r.status === "PENDING") ||
      (existingList || [])[0];

    if (targetReq) {
      resultReq = await deploymentRequestRepository.updateStatus(
        targetReq.id,
        "HOSTED",
        adminUserId,
        undefined,
        {
          hosted_at: hostedAt.toISOString(),
          expires_at: expiresAt.toISOString(),
        },
      );
    } else {
      const { data: created, error: createErr } = await supabase
        .from("deployment_requests")
        .insert({
          invitation_id: invitation.id,
          requested_by: invitation.client_id || adminUserId,
          status: "HOSTED",
          reviewed_by: adminUserId || null,
          reviewed_at: hostedAt.toISOString(),
          hosted_at: hostedAt.toISOString(),
          expires_at: expiresAt.toISOString(),
        })
        .select()
        .single();
      if (createErr) {
        throw formatSupabaseError(createErr, "Failed to create hosted deployment.");
      }
      resultReq = created as DeploymentRequest;
    }

    // Ensure invitation itself is marked Published
    await invitationRepository.update(invitation.id, { status: "Published" });
    return resultReq;
  },
  remove: async (requestId: string): Promise<boolean> => {
    try {
      const { data: req } = await supabase
        .from("deployment_requests")
        .select("invitation_id")
        .eq("id", requestId)
        .maybeSingle();

      const { error } = await supabase
        .from("deployment_requests")
        .delete()
        .eq("id", requestId);
      if (error) {
        throw formatSupabaseError(error, "Error deleting deployment request.");
      }

      if (req?.invitation_id) {
        await supabase
          .from("invitations")
          .update({ status: "Draft" })
          .eq("id", req.invitation_id);
      }
      return true;
    } catch (err) {
      console.error("Failed to remove deployment request:", err);
      throw err;
    }
  },
};

export const analyticsRepository = {
  summary: (invitationId: string | "ALL" = "ALL"): Promise<AnalyticsSummary | null> =>
    delay(db.analytics.find((a) => a.invitationId === invitationId) ?? null),
};

export const settingsRepository = {
  get: () => delay(db.settings),
  update: (patch: Partial<typeof mockSettings>) => {
    db.settings = { ...db.settings, ...patch };
    return delay(db.settings);
  },
};

export const authRepository = {
  signIn: (email: string, role: "ADMIN" | "CLIENT"): Promise<User> => {
    const user =
      db.users.find((u) => u.email === email && u.role === role) ??
      ({
        id: id("u"),
        name: role === "ADMIN" ? "Platform Admin" : "CandyInvito Client",
        email,
        role,
        avatarInitials: email.slice(0, 2).toUpperCase(),
      } as any);
    return delay(user, 400);
  },
  signOut: () => delay(true, 120),
};

