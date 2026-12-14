import { supabase } from "../supabase";
import { resolvePublicSiteOrigin } from "../publishing";
import {
  serverApproveAndDeploy,
  serverDeleteDeployment,
  serverRejectDeploymentRequest,
  serverSubmitPublishRequest,
  serverSubmitRsvp,
} from "../publishing-server";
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
  HostedDeployment,
  Invitation,
  InvitationSection,
  Rsvp,
  Template,
  Theme,
  User,
  DeploymentRequest,
} from "@/lib/types";

async function getClientServerArgs() {
  const { data } = await supabase.auth.getSession();
  return {
    accessToken: data?.session?.access_token || "",
    origin: resolvePublicSiteOrigin(),
    supabaseUrl: import.meta.env["VITE_SUPABASE_URL"] || "",
    supabaseKey: import.meta.env["VITE_SUPABASE_ANON_KEY"] || "",
  };
}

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

async function getCanonicalTemplates(): Promise<Template[]> {
  // Dynamic import avoids circular static evaluation between TemplateRegistry -> RsvpModal -> repositories -> TemplateRegistry
  const { themeCapabilities } = await import("../../templates/TemplateRegistry");
  return Object.values(themeCapabilities).map((theme) => ({
    id: theme.id,
    slug: theme.id,
    name: theme.name,
    tagline: theme.description,
    style: theme.styleCategory,
    sections: theme.sections.map((s) => s.id),
    previewImage: theme.thumbnail,
    popularity: 100,
    isPremium: false,
  }));
}

export const templateRepository = {
  list: async () => getCanonicalTemplates(),
  get: async (templateId: string) => {
    const list = await getCanonicalTemplates();
    return list.find((t) => t.id === templateId) ?? null;
  },
  getBySlug: async (slug: string) => {
    const list = await getCanonicalTemplates();
    return list.find((t) => t.slug === slug) ?? null;
  },
  create: async (_input: Omit<Template, "id">) => {
    throw new Error("Cannot create templates at runtime");
  },
  update: async (_templateId: string, _patch: Partial<Template>) => {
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
    const status: "ATTENDING" | "DECLINED" = isAttending ? "ATTENDING" : "DECLINED";
    const guestsCount =
      input.guests_count !== undefined
        ? Number(input.guests_count)
        : input.guestCount !== undefined
          ? Number(input.guestCount)
          : input.guests !== undefined
            ? Number(input.guests)
            : isAttending ? 1 : 1;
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

    // 1. Prefer server-backed RSVP submission (avoids anon SELECT policy failures)
    try {
      const serverArgs = await getClientServerArgs();
      const serverRes = await serverSubmitRsvp({
        data: {
          invitationId,
          guestName,
          status,
          email: email || undefined,
          guestsCount,
          message: message || undefined,
          supabaseUrl: serverArgs.supabaseUrl,
          supabaseKey: serverArgs.supabaseKey,
        },
      });
      if (serverRes?.ok && serverRes?.rsvp) {
        insertedData = serverRes.rsvp;
      }
    } catch (serverErr) {
      console.warn("Server RSVP submit fallback to client insert:", serverErr);
    }

    // 2. Direct Supabase fallback WITHOUT .select() so anon callers don't hit 401 on rsvps SELECT
    if (!insertedData) {
      try {
        let attemptRow: Record<string, any> = { ...fullRow };
        for (let attempt = 0; attempt < 4; attempt++) {
          const { error } = await supabase.from("rsvps").insert(attemptRow);
          if (!error) {
            insertedData = {
              id: `rsvp_${Date.now()}`,
              created_at: new Date().toISOString(),
              ...attemptRow,
            };
            break;
          }
          console.warn("Supabase RSVP insert warning:", error);
          const msg = error.message || "";
          if (error.code === "42703" || error.code === "PGRST204" || msg.includes("does not exist")) {
            let stripped = false;
            for (const optionalKey of ["email", "guests_count", "message", "attending"]) {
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
      } catch (e) {
        console.warn("Supabase RSVP insert exception:", e);
      }
    }

    if (!insertedData) {
      throw new Error("Could not submit your RSVP to the server. Please verify the invitation is published and try again.");
    }

    const finalRecord = {
      ...insertedData,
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

export const hostedDeploymentRepository = {
  list: async (invitationId?: string): Promise<HostedDeployment[]> => {
    let query = supabase
      .from("deployments")
      .select("*")
      .order("created_at", { ascending: false });
    if (invitationId) {
      query = query.eq("invitation_id", invitationId);
    }
    const { data, error } = await query;
    if (error) {
      console.warn("hostedDeploymentRepository.list warning:", error);
      return [];
    }
    return (data || []) as HostedDeployment[];
  },
  getLatestByInvitation: async (
    invitationId: string,
  ): Promise<HostedDeployment | null> => {
    const { data, error } = await supabase
      .from("deployments")
      .select("*")
      .eq("invitation_id", invitationId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      console.warn("hostedDeploymentRepository.getLatestByInvitation warning:", error);
      return null;
    }
    return (data as HostedDeployment) || null;
  },
};

export const deploymentRequestRepository = {
  list: async (userId?: string) => {
    let query = supabase
      .from("deployment_requests")
      .select("*")
      .order("created_at", { ascending: false });
    if (userId) {
      query = query.eq("requested_by", userId);
    }
    const { data, error } = await query;
    if (error) {
      console.error("deployment_requests error", error);
      throw formatSupabaseError(error, "Failed to load deployment requests.");
    }
    return (data || []) as DeploymentRequest[];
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
  submitPublishRequest: async (
    invitationId: string,
    userId: string,
    invitationRecord?: Partial<Invitation>,
  ) => {
    const savedInv = await invitationRepository.ensureInDatabase(
      invitationRecord || invitationId,
      userId,
    );
    const serverArgs = await getClientServerArgs();
    const res = await serverSubmitPublishRequest({
      data: {
        invitationId: savedInv?.id || invitationId,
        invitationSnapshot: savedInv
          ? {
              id: savedInv.id,
              client_id: savedInv.client_id,
              slug: savedInv.slug,
              couple_names: savedInv.couple_names,
              template_id: savedInv.template_id,
              content: savedInv.content,
            }
          : invitationRecord,
        accessToken: serverArgs.accessToken,
        supabaseUrl: serverArgs.supabaseUrl,
        supabaseKey: serverArgs.supabaseKey,
      },
    });
    return res;
  },
  request: async (
    invitationId: string,
    userId: string,
    invitationRecord?: Partial<Invitation>,
  ) => {
    const res = await deploymentRequestRepository.submitPublishRequest(
      invitationId,
      userId,
      invitationRecord,
    );
    const reqObj = res.request as DeploymentRequest & {
      __deduplicated?: boolean;
      __summary?: any;
    };
    if (reqObj) {
      reqObj.__deduplicated = Boolean(res.deduplicated);
      reqObj.__summary = res.summary;
    }
    return reqObj;
  },
  approveAndDeploy: async (params: {
    invitationId: string;
    requestId?: string;
    durationDays?: number;
    origin?: string;
  }) => {
    const serverArgs = await getClientServerArgs();
    const res = await serverApproveAndDeploy({
      data: {
        invitationId: params.invitationId,
        requestId: params.requestId,
        durationDays: params.durationDays || 90,
        origin: params.origin || serverArgs.origin,
        accessToken: serverArgs.accessToken,
        supabaseUrl: serverArgs.supabaseUrl,
        supabaseKey: serverArgs.supabaseKey,
      },
    });
    return res;
  },
  reject: async (
    requestId: string,
    invitationId: string,
    rejectionReason: string,
  ) => {
    const serverArgs = await getClientServerArgs();
    const res = await serverRejectDeploymentRequest({
      data: {
        requestId,
        invitationId,
        rejectionReason,
        accessToken: serverArgs.accessToken,
        supabaseUrl: serverArgs.supabaseUrl,
        supabaseKey: serverArgs.supabaseKey,
      },
    });
    return res;
  },
  updateStatus: async (
    requestId: string,
    status: "APPROVED" | "REJECTED" | "HOSTED",
    reviewedBy: string,
    rejectionReason?: string,
    additionalData?: any,
  ) => {
    const { data: reqRow } = await supabase
      .from("deployment_requests")
      .select("invitation_id")
      .eq("id", requestId)
      .maybeSingle();

    if (status === "REJECTED" && reqRow?.invitation_id) {
      const rejected = await deploymentRequestRepository.reject(
        requestId,
        reqRow.invitation_id,
        rejectionReason || "Changes requested by admin.",
      );
      return rejected.request as DeploymentRequest;
    }

    if ((status === "HOSTED" || status === "APPROVED") && reqRow?.invitation_id) {
      const deployed = await deploymentRequestRepository.approveAndDeploy({
        requestId,
        invitationId: reqRow.invitation_id,
        durationDays: 90,
      });
      if (!deployed.ok) {
        throw new Error(deployed.error || "Deployment failed.");
      }
      return deployed.request as DeploymentRequest;
    }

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
    if (error) {
      throw formatSupabaseError(
        error,
        `Failed to update deployment status to ${status}.`,
      );
    }
    return data as DeploymentRequest;
  },
  hostInvitationDirect: async (
    invitation: Invitation,
    _adminUserId: string,
    durationDays: number = 90,
  ) => {
    const res = await deploymentRequestRepository.approveAndDeploy({
      invitationId: invitation.id,
      durationDays,
    });
    if (!res.ok) {
      throw new Error(
        res.error || "Deployment failed during verification. Check Retry options.",
      );
    }
    return res.request as DeploymentRequest;
  },
  remove: async (requestId: string, invitationId?: string): Promise<boolean> => {
    let targetInvitationId = invitationId || "";
    if (!targetInvitationId) {
      const { data: req } = await supabase
        .from("deployment_requests")
        .select("invitation_id")
        .eq("id", requestId)
        .maybeSingle();
      targetInvitationId = req?.invitation_id || "";
    }
    if (!targetInvitationId) {
      throw new Error("Could not find associated invitation for this deployment.");
    }
    const serverArgs = await getClientServerArgs();
    await serverDeleteDeployment({
      data: {
        requestId,
        invitationId: targetInvitationId,
        accessToken: serverArgs.accessToken,
        supabaseUrl: serverArgs.supabaseUrl,
        supabaseKey: serverArgs.supabaseKey,
      },
    });
    return true;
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

