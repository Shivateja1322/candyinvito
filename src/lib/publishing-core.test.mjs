import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const vite = await createServer({
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true },
  appType: "custom",
});
const [
  { DEPLOYMENT_FAILED_PREFIX, isInvitationPubliclyAccessible, resolvePublishingStatus },
  { approveAndDeployCore, submitRsvpCore },
] = await Promise.all([
  vite.ssrLoadModule("/src/lib/publishing.ts"),
  vite.ssrLoadModule("/src/lib/publishing-core.ts"),
]);
after(async () => vite.close());

const publicCheckTime = new Date("2026-12-15T12:00:00.000Z");
const publishedInvitation = {
  id: "invitation-live",
  slug: "live-123",
  status: "PUBLISHED",
};
const liveDeployment = {
  invitation_id: "invitation-live",
  status: "LIVE",
  live_from: "2020-01-01T00:00:00.000Z",
  expires_at: null,
};

class MemoryQuery {
  constructor(database, table) {
    this.database = database;
    this.table = table;
    this.operation = "select";
    this.payload = null;
    this.filters = [];
    this.maxRows = null;
  }

  select() {
    return this;
  }

  update(payload) {
    this.operation = "update";
    this.payload = payload;
    return this;
  }

  insert(payload) {
    this.operation = "insert";
    this.payload = payload;
    return this;
  }

  eq(column, value) {
    this.filters.push((row) => row[column] === value);
    return this;
  }

  order() {
    return this;
  }

  limit(count) {
    this.maxRows = count;
    return this;
  }

  async maybeSingle() {
    const result = await this.execute();
    return { data: result.data[0] || null, error: result.error };
  }

  async single() {
    const result = await this.execute();
    return { data: result.data[0] || null, error: result.error };
  }

  then(resolve, reject) {
    return this.execute().then(resolve, reject);
  }

  async execute() {
    const rows = this.database.tables[this.table] || [];
    const matches = rows.filter((row) => this.filters.every((filter) => filter(row)));

    if (this.operation === "insert") {
      const inserted = this.payload.map((row) => ({
        ...row,
        id: row.id || `${this.table}-${++this.database.nextId}`,
        created_at: row.created_at || new Date().toISOString(),
      }));
      rows.push(...inserted);
      this.database.tables[this.table] = rows;
      return { data: inserted, error: null };
    }

    if (this.operation === "update") {
      matches.forEach((row) => Object.assign(row, this.payload));
      return { data: matches, error: null };
    }

    return {
      data: this.maxRows === null ? matches : matches.slice(0, this.maxRows),
      error: null,
    };
  }
}

function createPublishingFixture() {
  const invitation = {
    id: "invitation-1",
    client_id: "client-1",
    slug: "arun-84b4",
    couple_names: "Arun and Priya",
    template_id: "classic",
    content: {},
    status: "Ready",
  };
  const request = {
    id: "request-1",
    invitation_id: invitation.id,
    requested_by: invitation.client_id,
    status: "PENDING",
    created_at: new Date().toISOString(),
  };
  const database = {
    nextId: 0,
    tables: {
      invitations: [invitation],
      deployment_requests: [request],
      deployments: [],
      notifications: [],
    },
    from(table) {
      return new MemoryQuery(this, table);
    },
  };
  const actor = {
    url: "https://supabase.example",
    anonKey: "public-anon-key",
    userClient: database,
    dbClient: database,
    authUser: { id: "admin-1", email: "admin@example.test" },
    isAdmin: true,
  };

  return { actor, database, invitation, request };
}

function createDeps(actor, fetchFn) {
  return {
    actor,
    fetchFn,
    sleepFn: async () => {},
  };
}

function createRsvpDatabase(invitation, deployments) {
  return {
    nextId: 0,
    tables: {
      invitations: [invitation],
      deployments: deployments.map((deployment) => ({
        ...deployment,
        invitation_id: invitation.id,
      })),
      rsvps: [],
    },
    from(table) {
      return new MemoryQuery(this, table);
    },
  };
}

test("published invitation with an active LIVE deployment is publicly accessible", () => {
  assert.equal(
    isInvitationPubliclyAccessible(publishedInvitation, liveDeployment, publicCheckTime),
    true,
  );
  assert.equal(
    resolvePublishingStatus(publishedInvitation, null, liveDeployment).isLive,
    true,
  );
});

test("HOSTED request without a LIVE deployment is not publicly accessible", () => {
  assert.equal(
    isInvitationPubliclyAccessible(publishedInvitation, null, publicCheckTime),
    false,
  );
  assert.equal(
    resolvePublishingStatus(publishedInvitation, { status: "HOSTED" }, null).isLive,
    false,
  );
});

test("future live_from does not make an invitation publicly accessible", () => {
  assert.equal(
    isInvitationPubliclyAccessible(
      publishedInvitation,
      { ...liveDeployment, live_from: "2026-12-15T12:00:00.001Z" },
      publicCheckTime,
    ),
    false,
  );
});

test("a LIVE deployment for another invitation does not grant public access", () => {
  assert.equal(
    isInvitationPubliclyAccessible(
      publishedInvitation,
      { ...liveDeployment, invitation_id: "another-invitation" },
      publicCheckTime,
    ),
    false,
  );
});

test("expired deployment does not make an invitation publicly accessible", () => {
  assert.equal(
    isInvitationPubliclyAccessible(
      publishedInvitation,
      { ...liveDeployment, expires_at: "2026-12-15T11:59:59.999Z" },
      publicCheckTime,
    ),
    false,
  );
});

test("Published invitation without a deployment is not publicly accessible", () => {
  assert.equal(
    isInvitationPubliclyAccessible(publishedInvitation, [], publicCheckTime),
    false,
  );
  assert.equal(
    resolvePublishingStatus(publishedInvitation, null, null).isLive,
    false,
  );
});

test("draft and pending invitations are not publicly accessible", () => {
  assert.equal(
    isInvitationPubliclyAccessible(
      { ...publishedInvitation, status: "Draft" },
      liveDeployment,
      publicCheckTime,
    ),
    false,
  );
  assert.equal(
    resolvePublishingStatus(
      { ...publishedInvitation, status: "Ready" },
      { status: "PENDING" },
      liveDeployment,
    ).isLive,
    false,
  );
});

test("guest RSVP submission succeeds for an active published deployment", async () => {
  const database = createRsvpDatabase(publishedInvitation, [liveDeployment]);
  const result = await submitRsvpCore(
    {
      invitationId: publishedInvitation.id,
      guestName: "Guest",
      status: "ATTENDING",
      supabaseUrl: "https://candyinvito.supabase.co",
      supabaseKey: "public-test-anon-key",
    },
    {
      createClientFn: () => database,
      nowFn: () => publicCheckTime,
    },
  );

  assert.equal(result.ok, true);
  assert.equal(database.tables.rsvps.length, 1);
  assert.equal(database.tables.rsvps[0].invitation_id, publishedInvitation.id);
});

test("guest RSVP submission rejects invitations without an active deployment", async () => {
  const database = createRsvpDatabase(publishedInvitation, []);
  await assert.rejects(
    submitRsvpCore(
      {
        invitationId: publishedInvitation.id,
        guestName: "Guest",
        status: "ATTENDING",
        supabaseUrl: "https://candyinvito.supabase.co",
        supabaseKey: "public-test-anon-key",
      },
      {
        createClientFn: () => database,
        nowFn: () => publicCheckTime,
      },
    ),
    /not currently accepting guest RSVPs/,
  );
  assert.equal(database.tables.rsvps.length, 0);
});

test("approval preserves a retryable request when the public route returns 404", async () => {
  const { actor, database, invitation, request } = createPublishingFixture();
  let fetchCount = 0;
  const result = await approveAndDeployCore(
    {
      invitationId: invitation.id,
      requestId: request.id,
      origin: "https://candyinvito.example.workers.dev",
    },
    createDeps(actor, async () => {
      fetchCount += 1;
      return new Response("Not found", { status: 404 });
    }),
  );

  assert.equal(result.ok, false);
  assert.match(result.error, /HTTP 404/);
  assert.equal(fetchCount, 6);
  assert.equal(database.tables.invitations[0].status, "Ready");
  assert.equal(database.tables.deployments[0].status, "ERROR");
  assert.equal(database.tables.deployment_requests[0].status, "APPROVED");
  assert.ok(
    database.tables.deployment_requests[0].rejection_reason.startsWith(
      DEPLOYMENT_FAILED_PREFIX,
    ),
  );
  assert.notEqual(database.tables.deployment_requests[0].status, "HOSTED");
});

test("a successful route must render the invitation-specific marker before hosting is finalized", async () => {
  const { actor, database, invitation, request } = createPublishingFixture();
  const result = await approveAndDeployCore(
    {
      invitationId: invitation.id,
      requestId: request.id,
      origin: "https://candyinvito.example.workers.dev",
    },
    {
      ...createDeps(
        actor,
        async () =>
          new Response(
            `<main data-candyinvito-invitation="${invitation.slug}">${invitation.couple_names}</main>`,
            { status: 200 },
          ),
      ),
      createAnonClientFn: () => database,
    },
  );

  assert.equal(result.ok, true);
  assert.equal(database.tables.invitations[0].status, "Published");
  assert.equal(database.tables.deployments[0].status, "LIVE");
  assert.equal(database.tables.deployment_requests[0].status, "HOSTED");
});

test("a 200 response containing only the URL slug is not proof the invitation rendered", async () => {
  const { actor, database, invitation, request } = createPublishingFixture();
  const result = await approveAndDeployCore(
    {
      invitationId: invitation.id,
      requestId: request.id,
      origin: "https://candyinvito.example.workers.dev",
    },
    createDeps(
      actor,
      async () =>
        new Response(`<html><body>${invitation.slug} router payload</body></html>`, {
          status: 200,
        }),
    ),
  );

  assert.equal(result.ok, false);
  assert.match(result.error, /did not render this invitation/);
  assert.equal(database.tables.deployment_requests[0].status, "APPROVED");
  assert.equal(database.tables.deployments[0].status, "ERROR");
});
