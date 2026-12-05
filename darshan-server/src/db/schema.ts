import {
  pgTable,
  pgEnum,
  uuid,
  text,
  varchar,
  timestamp,
  boolean,
  integer,
  bigint,
  jsonb,
  uniqueIndex,
  index,
  check,
  foreignKey,
  primaryKey,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';

// Enums
export const requestStatusEnum = pgEnum('request_status', [
  'OPEN',
  'IN_PROGRESS',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'COMPLETED',
]);
export const scheduleRequestStatusEnum = pgEnum('schedule_request_status', [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
  'PUBLISHED',
  'TAKEN_DOWN',
  'EXPIRED',
]);
export const scheduleReservationStateEnum = pgEnum('schedule_reservation_state', [
  'HELD',
  'RESERVED',
  'PUBLISHED',
  'RELEASED',
  'EXPIRED',
  'CANCELLED',
]);
export const publishStatusEnum = pgEnum('publish_status', ['ACTIVE', 'TAKEN_DOWN']);
export const mediaTypeEnum = pgEnum('media_type', ['IMAGE', 'VIDEO', 'DOCUMENT', 'WEBPAGE']);
export const mediaStatusEnum = pgEnum('media_status', ['PENDING', 'PROCESSING', 'READY', 'FAILED']);
export const screenStatusEnum = pgEnum('screen_status', ['ACTIVE', 'INACTIVE', 'OFFLINE']);
export const commandTypeEnum = pgEnum('command_type', [
  'REBOOT',
  'REFRESH',
  'TEST_PATTERN',
  'TAKE_SCREENSHOT',
  'SET_SCREENSHOT_INTERVAL',
  'REFRESH_SCHEDULE',
  'SCREENSHOT',
  'CLEAR_CACHE',
  'PING',
  'RESYNC',
  'SET_ACTIVE_DISPLAY',
]);
export const commandStatusEnum = pgEnum('command_status', [
  'PENDING',
  'SENT',
  'ACKNOWLEDGED',
  'COMPLETED',
  'FAILED',
  'LEASED',
  'PROCESSING',
  'ACKED_SUCCESS',
  'ACKED_FAILURE',
  'EXPIRED',
  'DEAD_LETTER',
  'CANCELLED',
]);
export const chatConversationTypeEnum = pgEnum('chat_conversation_type', [
  'DM',
  'GROUP_CLOSED',
  'FORUM_OPEN',
]);
export const chatConversationStateEnum = pgEnum('chat_conversation_state', [
  'ACTIVE',
  'ARCHIVED',
  'DELETED',
]);
export const chatInvitePolicyEnum = pgEnum('chat_invite_policy', [
  'ANY_MEMBER_CAN_INVITE',
  'ADMINS_ONLY_CAN_INVITE',
  'INVITES_DISABLED',
]);
export const chatMemberRoleEnum = pgEnum('chat_member_role', [
  'OWNER',
  'CHAT_ADMIN',
  'MOD',
  'MEMBER',
]);
export const chatRevisionActionEnum = pgEnum('chat_revision_action', ['EDIT', 'DELETE']);
export const chatBookmarkTypeEnum = pgEnum('chat_bookmark_type', ['LINK', 'FILE', 'MESSAGE']);

// Users table
export const roles = pgTable(
  'roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 100 }).notNull().unique(),
    description: text('description'),
    permissions: jsonb('permissions').notNull().default({}),
    is_system: boolean('is_system').notNull().default(false),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    nameIdx: uniqueIndex('roles_name_idx').on(table.name),
  })
);

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: varchar('email', { length: 255 }).notNull().unique(),
    password_hash: text('password_hash').notNull(),
    first_name: varchar('first_name', { length: 100 }),
    last_name: varchar('last_name', { length: 100 }),
    role_id: uuid('role_id').notNull(),
    department_id: uuid('department_id'),
    is_active: boolean('is_active').notNull().default(true),
    deleted_at: timestamp('deleted_at'),
    deleted_by: uuid('deleted_by'),
    ext: jsonb('ext'),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    emailIdx: uniqueIndex('users_email_idx').on(table.email),
    roleIdx: index('users_role_id_idx').on(table.role_id),
    deletedAtIdx: index('users_deleted_at_idx').on(table.deleted_at),
    deletedByFk: foreignKey({
      columns: [table.deleted_by],
      foreignColumns: [table.id],
      name: 'users_deleted_by_fk',
    }).onDelete('restrict'),
  })
);

// Departments table
export const departments = pgTable('departments', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 255 }).notNull(),
  description: text('description'),
  created_at: timestamp('created_at').notNull().defaultNow(),
  updated_at: timestamp('updated_at').notNull().defaultNow(),
});

// The scalar users.department_id stays the primary department and the legacy
// API/JWT field. Only explicitly assigned extra memberships live here.
export const userAdditionalDepartments = pgTable(
  'user_additional_departments',
  {
    user_id: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    department_id: uuid('department_id').notNull().references(() => departments.id, { onDelete: 'restrict' }),
    assigned_by: uuid('assigned_by').references(() => users.id, { onDelete: 'set null' }),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.user_id, table.department_id] }),
    userIdx: index('user_additional_departments_user_id_idx').on(table.user_id),
    departmentIdx: index('user_additional_departments_department_id_idx').on(table.department_id),
  })
);

export const userDepartmentRelations = relations(users, ({ one, many }) => ({
  primaryDepartment: one(departments, {
    fields: [users.department_id],
    references: [departments.id],
    relationName: 'primaryDepartment',
  }),
  additionalDepartments: many(userAdditionalDepartments, { relationName: 'memberUser' }),
}));

export const departmentMembershipRelations = relations(departments, ({ many }) => ({
  additionalUsers: many(userAdditionalDepartments, { relationName: 'memberDepartment' }),
}));

export const additionalDepartmentRelations = relations(userAdditionalDepartments, ({ one }) => ({
  user: one(users, {
    fields: [userAdditionalDepartments.user_id],
    references: [users.id],
    relationName: 'memberUser',
  }),
  department: one(departments, {
    fields: [userAdditionalDepartments.department_id],
    references: [departments.id],
    relationName: 'memberDepartment',
  }),
}));

// Sessions table (for JWT JTI revocation)
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    user_id: uuid('user_id').notNull(),
    access_jti: varchar('access_jti', { length: 255 }).notNull(),
    expires_at: timestamp('expires_at').notNull(),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    userIdIdx: index('sessions_user_id_idx').on(table.user_id),
    jtiIdx: uniqueIndex('sessions_access_jti_idx').on(table.access_jti),
  })
);

// Storage objects (MinIO references)
export const storageObjects = pgTable(
  'storage_objects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bucket: varchar('bucket', { length: 255 }).notNull(),
    object_key: varchar('object_key', { length: 1024 }).notNull(),
    content_type: varchar('content_type', { length: 100 }),
    size: integer('size'),
    sha256: varchar('sha256', { length: 64 }),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    bucketKeyIdx: uniqueIndex('storage_objects_bucket_key_idx').on(table.bucket, table.object_key),
  })
);

// Media table
export const media = pgTable(
  'media',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 255 }).notNull(),
    type: mediaTypeEnum('type').notNull(),
    status: mediaStatusEnum('status').notNull().default('PENDING'),
    source_object_id: uuid('source_object_id'),
    source_bucket: varchar('source_bucket', { length: 255 }),
    source_object_key: varchar('source_object_key', { length: 1024 }),
    source_content_type: varchar('source_content_type', { length: 255 }),
    source_size: integer('source_size'),
    source_url: text('source_url'),
    ready_object_id: uuid('ready_object_id'),
    thumbnail_object_id: uuid('thumbnail_object_id'),
    status_reason: varchar('status_reason', { length: 120 }),
    deleted_at: timestamp('deleted_at'),
    deleted_by: uuid('deleted_by'),
    duration_seconds: integer('duration_seconds'),
    width: integer('width'),
    height: integer('height'),
    page_count: integer('page_count'),
    webpage_preview_captured_at: timestamp('webpage_preview_captured_at'),
    webpage_preview_attempted_at: timestamp('webpage_preview_attempted_at'),
    webpage_preview_refresh_token: uuid('webpage_preview_refresh_token'),
    webpage_preview_last_error: varchar('webpage_preview_last_error', { length: 120 }),
    created_by: uuid('created_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
    owner_scope: varchar('owner_scope', { length: 16 }).notNull().default('RESTRICTED'),
    owner_department_id: uuid('owner_department_id').references(() => departments.id, {
      onDelete: 'restrict',
    }),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    createdByIdx: index('media_created_by_idx').on(table.created_by),
    ownerIdx: index('media_owner_idx').on(table.owner_scope, table.owner_department_id),
    statusIdx: index('media_status_idx').on(table.status),
    webpagePreviewDueIdx: index('media_webpage_preview_due_idx').on(
      table.type,
      table.status,
      table.webpage_preview_attempted_at
    ),
    ownerScopeCheck: check(
      'media_owner_scope_check',
      sql`(${table.owner_scope} = 'DEPARTMENT' AND ${table.owner_department_id} IS NOT NULL) OR (${table.owner_scope} IN ('ORGANIZATION', 'RESTRICTED') AND ${table.owner_department_id} IS NULL)`
    ),
  })
);

// Resumable browser-to-object-storage uploads. The final media record is kept
// PENDING until the staging object is verified and promoted to its immutable
// canonical key.
export const mediaUploadSessions = pgTable(
  'media_upload_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    media_id: uuid('media_id').notNull(),
    created_by: uuid('created_by').notNull(),
    idempotency_key: varchar('idempotency_key', { length: 255 }).notNull(),
    state: varchar('state', { length: 32 }).notNull().default('INITIALIZING'),
    strategy: varchar('strategy', { length: 16 }).notNull(),
    original_filename: varchar('original_filename', { length: 512 }).notNull(),
    display_name: varchar('display_name', { length: 255 }).notNull(),
    content_type: varchar('content_type', { length: 255 }).notNull(),
    expected_size: integer('expected_size').notNull(),
    checksum_sha256: varchar('checksum_sha256', { length: 64 }).notNull(),
    part_size: integer('part_size'),
    staging_bucket: varchar('staging_bucket', { length: 255 }).notNull(),
    staging_object_key: varchar('staging_object_key', { length: 1024 }).notNull(),
    canonical_bucket: varchar('canonical_bucket', { length: 255 }).notNull(),
    canonical_object_key: varchar('canonical_object_key', { length: 1024 }).notNull(),
    multipart_upload_id: text('multipart_upload_id'),
    expires_at: timestamp('expires_at').notNull(),
    completed_at: timestamp('completed_at'),
    aborted_at: timestamp('aborted_at'),
    failure_reason: varchar('failure_reason', { length: 120 }),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    mediaIdIdx: uniqueIndex('media_upload_sessions_media_id_idx').on(table.media_id),
    userIdempotencyIdx: uniqueIndex('media_upload_sessions_user_idempotency_idx').on(
      table.created_by,
      table.idempotency_key
    ),
    expiresAtIdx: index('media_upload_sessions_expires_at_idx').on(table.expires_at),
    stateExpiresIdx: index('media_upload_sessions_state_expires_at_idx').on(
      table.state,
      table.expires_at
    ),
  })
);

// Presentations table
export const presentations = pgTable(
  'presentations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 255 }).notNull(),
    description: text('description'),
    layout_id: uuid('layout_id'),
    created_by: uuid('created_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
    owner_scope: varchar('owner_scope', { length: 16 }).notNull().default('RESTRICTED'),
    owner_department_id: uuid('owner_department_id').references(() => departments.id, {
      onDelete: 'restrict',
    }),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    createdByIdx: index('presentations_created_by_idx').on(table.created_by),
    ownerIdx: index('presentations_owner_idx').on(table.owner_scope, table.owner_department_id),
    layoutIdx: index('presentations_layout_id_idx').on(table.layout_id),
    ownerScopeCheck: check(
      'presentations_owner_scope_check',
      sql`(${table.owner_scope} = 'DEPARTMENT' AND ${table.owner_department_id} IS NOT NULL) OR (${table.owner_scope} IN ('ORGANIZATION', 'RESTRICTED') AND ${table.owner_department_id} IS NULL)`
    ),
  })
);

// Presentation items table
export const presentationItems = pgTable(
  'presentation_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    presentation_id: uuid('presentation_id').notNull().references(() => presentations.id, { onDelete: 'cascade' }),
    media_id: uuid('media_id').notNull(),
    order: integer('order').notNull(),
    duration_seconds: integer('duration_seconds'),
    page_number: integer('page_number'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    presentationIdIdx: index('presentation_items_presentation_id_idx').on(table.presentation_id),
  })
);

// Presentation slot items table (layout-based playlists)
export const presentationSlotItems = pgTable(
  'presentation_slot_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    presentation_id: uuid('presentation_id').notNull().references(() => presentations.id, { onDelete: 'cascade' }),
    slot_id: varchar('slot_id', { length: 255 }).notNull(),
    media_id: uuid('media_id').notNull(),
    order: integer('order').notNull().default(0),
    duration_seconds: integer('duration_seconds'),
    fit_mode: varchar('fit_mode', { length: 50 }),
    audio_enabled: boolean('audio_enabled').default(false),
    loop_enabled: boolean('loop_enabled').default(false),
    page_number: integer('page_number'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    presentationSlotIdx: index('presentation_slot_items_presentation_id_idx').on(
      table.presentation_id
    ),
  })
);

// Schedules table
export const schedules = pgTable(
  'schedules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 255 }).notNull(),
    description: text('description'),
    timezone: varchar('timezone', { length: 100 }),
    start_at: timestamp('start_at').notNull(),
    end_at: timestamp('end_at').notNull(),
    revision: integer('revision').notNull().default(1),
    is_active: boolean('is_active').notNull().default(true),
    created_by: uuid('created_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
    owner_scope: varchar('owner_scope', { length: 16 }).notNull().default('RESTRICTED'),
    owner_department_id: uuid('owner_department_id').references(() => departments.id, {
      onDelete: 'restrict',
    }),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    createdByIdx: index('schedules_created_by_idx').on(table.created_by),
    ownerIdx: index('schedules_owner_idx').on(table.owner_scope, table.owner_department_id),
    isActiveIdx: index('schedules_is_active_idx').on(table.is_active),
    startAtIdx: index('schedules_start_at_idx').on(table.start_at),
    endAtIdx: index('schedules_end_at_idx').on(table.end_at),
    ownerScopeCheck: check(
      'schedules_owner_scope_check',
      sql`(${table.owner_scope} = 'DEPARTMENT' AND ${table.owner_department_id} IS NOT NULL) OR (${table.owner_scope} IN ('ORGANIZATION', 'RESTRICTED') AND ${table.owner_department_id} IS NULL)`
    ),
  })
);

// Reusable live source policy. Published occurrences freeze this policy;
// admission credentials never belong in these durable authoring records.
export const liveSessions = pgTable(
  'live_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 255 }).notNull(),
    description: text('description'),
    presenter_user_id: uuid('presenter_user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
    microphone: boolean('microphone').notNull().default(false),
    screen_share_audio: boolean('screen_share_audio').notNull().default(false),
    is_active: boolean('is_active').notNull().default(true),
    revision: integer('revision').notNull().default(1),
    policy_revision: integer('policy_revision').notNull().default(1),
    created_by: uuid('created_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
    owner_scope: varchar('owner_scope', { length: 16 }).notNull().default('RESTRICTED'),
    owner_department_id: uuid('owner_department_id').references(() => departments.id, { onDelete: 'restrict' }),
    deleted_at: timestamp('deleted_at'),
    deleted_by: uuid('deleted_by').references(() => users.id, { onDelete: 'restrict' }),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    ownerIdx: index('live_sessions_owner_idx').on(table.owner_scope, table.owner_department_id),
    presenterIdx: index('live_sessions_presenter_idx').on(table.presenter_user_id),
    activeIdx: index('live_sessions_active_idx').on(table.is_active, table.deleted_at),
    revisionCheck: check('live_sessions_revision_check', sql`${table.revision} > 0`),
    policyRevisionCheck: check('live_sessions_policy_revision_check', sql`${table.policy_revision} > 0 AND ${table.policy_revision} <= ${table.revision}`),
    deletedInactiveCheck: check('live_sessions_deleted_inactive_check', sql`${table.deleted_at} IS NULL OR ${table.is_active} = false`),
    ownerScopeCheck: check('live_sessions_owner_scope_check', sql`(${table.owner_scope} = 'DEPARTMENT' AND ${table.owner_department_id} IS NOT NULL) OR (${table.owner_scope} IN ('ORGANIZATION', 'RESTRICTED') AND ${table.owner_department_id} IS NULL)`),
  })
);

// Asynchronous preparation creates verified, content-addressed copies before
// any approval transaction. Only the resulting manifest is approved/published.
export const liveFallbackPreparations = pgTable('live_fallback_preparations', {
  id: uuid('id').primaryKey().defaultRandom(),
  presentation_id: uuid('presentation_id').notNull(),
  created_by: uuid('created_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
  state: varchar('state', { length: 16 }).$type<'PENDING' | 'PROCESSING' | 'READY' | 'FAILED' | 'CANCELLED'>().notNull().default('PENDING'),
  source_fingerprint: varchar('source_fingerprint', { length: 64 }).notNull(),
  source_graph: jsonb('source_graph').notNull(),
  manifest: jsonb('manifest'),
  claim_token: uuid('claim_token'),
  lease_expires_at: timestamp('lease_expires_at'),
  failure_code: varchar('failure_code', { length: 120 }),
  created_at: timestamp('created_at').notNull().defaultNow(),
  updated_at: timestamp('updated_at').notNull().defaultNow(),
}, table => ({
  presentationIdx: index('live_fallback_preparations_presentation_idx').on(table.presentation_id, table.state),
  sourceIdx: index('live_fallback_preparations_source_idx').on(table.source_fingerprint),
  leaseIdx: index('live_fallback_preparations_lease_idx').on(table.state, table.lease_expires_at),
  stateCheck: check('live_fallback_preparations_state_check', sql`${table.state} IN ('PENDING','PROCESSING','READY','FAILED','CANCELLED')`),
  fingerprintCheck: check('live_fallback_preparations_fingerprint_check', sql`${table.source_fingerprint} ~ '^[0-9a-f]{64}$'`),
  readyCheck: check('live_fallback_preparations_ready_check', sql`${table.state} <> 'READY' OR (${table.manifest} IS NOT NULL AND jsonb_typeof(${table.manifest}) = 'object')`),
  claimCheck: check('live_fallback_preparations_claim_check', sql`(${table.state} = 'PROCESSING' AND ${table.claim_token} IS NOT NULL AND ${table.lease_expires_at} IS NOT NULL) OR (${table.state} <> 'PROCESSING' AND ${table.claim_token} IS NULL AND ${table.lease_expires_at} IS NULL)`),
}));

const liveAssetColumns = () => ({
  asset_id: uuid('asset_id').notNull(),
  media_id: uuid('media_id').notNull(),
  storage_object_id: uuid('storage_object_id').notNull().references(() => storageObjects.id, { onDelete: 'restrict' }),
  sha256: varchar('sha256', { length: 64 }).notNull(),
  size: bigint('size', { mode: 'number' }).notNull(),
  content_type: varchar('content_type', { length: 255 }).notNull(),
  render_type: varchar('render_type', { length: 16 }).$type<'image' | 'video' | 'pdf' | 'hls'>().notNull(),
  source_type: varchar('source_type', { length: 16 }).$type<'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'WEBPAGE'>().notNull(),
  status: varchar('status', { length: 16 }).$type<'READY'>().notNull().default('READY'),
  representation: varchar('representation', { length: 64 }).notNull(),
  dependencies: uuid('dependencies').array().notNull().default(sql`'{}'::uuid[]`),
  source_object_id: uuid('source_object_id'),
  source_sha256: varchar('source_sha256', { length: 64 }),
  source_content_type: varchar('source_content_type', { length: 255 }),
});

export const liveFallbackPreparationAssets = pgTable('live_fallback_preparation_assets', {
  preparation_id: uuid('preparation_id').notNull().references(() => liveFallbackPreparations.id, { onDelete: 'restrict' }),
  ...liveAssetColumns(),
}, table => ({
  pk: primaryKey({ columns: [table.preparation_id, table.asset_id] }),
  objectIdx: index('live_fallback_preparation_assets_object_idx').on(table.storage_object_id),
  mediaIdx: index('live_fallback_preparation_assets_media_idx').on(table.media_id),
  validCheck: check('live_fallback_preparation_assets_valid_check', sql`${table.status} = 'READY' AND ${table.sha256} ~ '^[0-9a-f]{64}$' AND ${table.size} > 0 AND ${table.render_type} IN ('image','video','pdf','hls') AND ${table.source_type} IN ('IMAGE','VIDEO','DOCUMENT','WEBPAGE')`),
}));

// These slots reserve scheduled intervals only. Actual running-room occupancy
// is a separate authority and must survive hold/window expiry until teardown.
export const liveScheduleOccurrences = pgTable('live_schedule_occurrences', {
  id: uuid('id').primaryKey().defaultRandom(),
  schedule_id: uuid('schedule_id').notNull(),
  schedule_item_id: uuid('schedule_item_id').notNull(),
  schedule_request_id: uuid('schedule_request_id'),
  reservation_token: uuid('reservation_token').notNull(),
  schedule_revision: integer('schedule_revision').notNull(),
  owner_user_id: uuid('owner_user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  live_session_id: uuid('live_session_id').notNull().references(() => liveSessions.id, { onDelete: 'restrict' }),
  presenter_user_id: uuid('presenter_user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  policy_revision: integer('policy_revision').notNull(),
  preparation_id: uuid('preparation_id').notNull().references(() => liveFallbackPreparations.id, { onDelete: 'restrict' }),
  approval_fingerprint: varchar('approval_fingerprint', { length: 64 }).notNull(),
  item_fingerprint: varchar('item_fingerprint', { length: 64 }).notNull(),
  frozen_policy: jsonb('frozen_policy').notNull(),
  screen_ids: uuid('screen_ids').array().notNull(),
  capacity_slot: integer('capacity_slot').notNull(),
  start_at: timestamp('start_at').notNull(),
  end_at: timestamp('end_at').notNull(),
  state: varchar('state', { length: 16 }).$type<'HELD' | 'RESERVED' | 'PUBLISHED' | 'RELEASED' | 'EXPIRED' | 'CANCELLED'>().notNull(),
  hold_expires_at: timestamp('hold_expires_at'),
  publish_id: uuid('publish_id'),
  approved_at: timestamp('approved_at'),
  published_at: timestamp('published_at'),
  released_at: timestamp('released_at'),
  release_reason: text('release_reason'),
  created_at: timestamp('created_at').notNull().defaultNow(),
  updated_at: timestamp('updated_at').notNull().defaultNow(),
}, table => ({
  tokenItemIdx: uniqueIndex('live_schedule_occurrences_token_item_idx').on(table.reservation_token, table.schedule_item_id),
  requestIdx: index('live_schedule_occurrences_request_idx').on(table.schedule_request_id),
  publishIdx: index('live_schedule_occurrences_publish_idx').on(table.publish_id),
  sourceIdx: index('live_schedule_occurrences_source_idx').on(table.live_session_id, table.state, table.end_at),
  windowCheck: check('live_schedule_occurrences_window_check', sql`${table.start_at} < ${table.end_at}`),
  slotCheck: check('live_schedule_occurrences_slot_check', sql`${table.capacity_slot} BETWEEN 1 AND 10`),
  stateCheck: check('live_schedule_occurrences_state_check', sql`${table.state} IN ('HELD','RESERVED','PUBLISHED','RELEASED','EXPIRED','CANCELLED')`),
}));

export const liveOccurrenceAssets = pgTable('live_occurrence_assets', {
  occurrence_id: uuid('occurrence_id').notNull().references(() => liveScheduleOccurrences.id, { onDelete: 'restrict' }),
  ...liveAssetColumns(),
}, table => ({
  pk: primaryKey({ columns: [table.occurrence_id, table.asset_id] }),
  objectIdx: index('live_occurrence_assets_object_idx').on(table.storage_object_id),
  mediaIdx: index('live_occurrence_assets_media_idx').on(table.media_id),
  validCheck: check('live_occurrence_assets_valid_check', sql`${table.status} = 'READY' AND ${table.sha256} ~ '^[0-9a-f]{64}$' AND ${table.size} > 0 AND ${table.render_type} IN ('image','video','pdf','hls') AND ${table.source_type} IN ('IMAGE','VIDEO','DOCUMENT','WEBPAGE')`),
}));

// Runtime occupancy is deliberately separate from scheduled reservations. No
// transient signaling credential or reusable fresh-authority grant is durable.
export const liveOccurrenceControls = pgTable('live_occurrence_controls', {
  occurrence_id: uuid('occurrence_id').primaryKey().references(() => liveScheduleOccurrences.id, { onDelete: 'restrict' }),
  enabled: boolean('enabled').notNull().default(true), revision: integer('revision').notNull().default(1),
  generation: integer('generation').notNull().default(0), current_run_id: uuid('current_run_id'),
  disabled_by: uuid('disabled_by'), disable_reason: text('disable_reason'),
  start_notified_at: timestamp('start_notified_at'), end_notified_at: timestamp('end_notified_at'),
  updated_at: timestamp('updated_at').notNull().defaultNow(),
});
export const liveMediaNodes = pgTable('live_media_nodes', {
  id: uuid('id').primaryKey(), managed_instance_id: uuid('managed_instance_id').notNull(),
  authority_epoch: uuid('authority_epoch').notNull(), endpoint_fingerprint: varchar('endpoint_fingerprint', { length: 64 }).notNull(),
  accepting_new_runs: boolean('accepting_new_runs').notNull().default(false),
  last_seen_at: timestamp('last_seen_at').notNull().defaultNow(), observed_dead_at: timestamp('observed_dead_at'),
  death_witness_id: uuid('death_witness_id'),
});
export const liveRuns = pgTable('live_runs', {
  id: uuid('id').primaryKey(), occurrence_id: uuid('occurrence_id').notNull().references(() => liveScheduleOccurrences.id, { onDelete: 'restrict' }),
  generation: integer('generation').notNull(), authority_epoch: uuid('authority_epoch').notNull(),
  node_instance_id: uuid('node_instance_id').notNull().references(() => liveMediaNodes.id, { onDelete: 'restrict' }),
  runtime_slot: integer('runtime_slot').notNull(),
  state: varchar('state', { length: 16 }).$type<'PREPARING' | 'RUNNING' | 'STOPPING' | 'STOPPED'>().notNull().default('PREPARING'),
  presenter_user_id: uuid('presenter_user_id').notNull(), presenter_session_jti: varchar('presenter_session_jti', { length: 255 }).notNull(),
  presenter_runtime_session_id: uuid('presenter_runtime_session_id').notNull(),
  operation_revision: bigint('operation_revision', { mode: 'number' }).notNull().default(1),
  revision: integer('revision').notNull().default(1), stop_reason: varchar('stop_reason', { length: 160 }),
  created_at: timestamp('created_at').notNull().default(sql`(now() AT TIME ZONE 'UTC')`), started_at: timestamp('started_at'), stopped_at: timestamp('stopped_at'),
  authority_age_anchor_at: timestamp('authority_age_anchor_at').notNull().default(sql`(now() AT TIME ZONE 'UTC')`),
  teardown_confirmed_at: timestamp('teardown_confirmed_at'), updated_at: timestamp('updated_at').notNull().default(sql`(now() AT TIME ZONE 'UTC')`),
}, table => ({
  occupiedSlot: uniqueIndex('live_runs_occupied_slot_idx').on(table.runtime_slot).where(sql`${table.teardown_confirmed_at} IS NULL`),
  activeOccurrence: uniqueIndex('live_runs_active_occurrence_idx').on(table.occurrence_id).where(sql`${table.teardown_confirmed_at} IS NULL`),
}));
export const liveAdmissions = pgTable('live_admissions', {
  id: uuid('id').primaryKey(), run_id: uuid('run_id').notNull().references(() => liveRuns.id, { onDelete: 'restrict' }),
  generation: integer('generation').notNull(), role: varchar('role', { length: 16 }).$type<'presenter' | 'receiver'>().notNull(),
  participant_id: varchar('participant_id', { length: 255 }).notNull(), user_id: uuid('user_id'), session_jti: varchar('session_jti', { length: 255 }),
  screen_id: uuid('screen_id'), certificate_serial: varchar('certificate_serial', { length: 255 }), runtime_session_id: uuid('runtime_session_id').notNull(),
  readiness: jsonb('readiness'), operation_revision: bigint('operation_revision', { mode: 'number' }).notNull().default(1),
  state: varchar('state', { length: 16 }).$type<'PENDING' | 'ACTIVE' | 'REVOKING' | 'REVOKED'>().notNull().default('PENDING'),
  last_authorized_at: timestamp('last_authorized_at'), created_at: timestamp('created_at').notNull().default(sql`(now() AT TIME ZONE 'UTC')`), revoked_at: timestamp('revoked_at'),
  authority_age_anchor_at: timestamp('authority_age_anchor_at').notNull().default(sql`(now() AT TIME ZONE 'UTC')`),
  teardown_confirmed_at: timestamp('teardown_confirmed_at'), updated_at: timestamp('updated_at').notNull().default(sql`(now() AT TIME ZONE 'UTC')`),
}, table => ({
  presenter: uniqueIndex('live_admissions_presenter_idx').on(table.run_id).where(sql`${table.role}='presenter' AND ${table.teardown_confirmed_at} IS NULL`),
  receiver: uniqueIndex('live_admissions_receiver_idx').on(table.run_id, table.screen_id).where(sql`${table.role}='receiver' AND ${table.teardown_confirmed_at} IS NULL`),
}));
export const liveMediaOperations = pgTable('live_media_operations', {
  id: uuid('id').primaryKey(), run_id: uuid('run_id').notNull().references(() => liveRuns.id, { onDelete: 'restrict' }),
  admission_id: uuid('admission_id').references(() => liveAdmissions.id, { onDelete: 'restrict' }),
  kind: varchar('kind', { length: 24 }).$type<'CREATE' | 'REVOKE_ADMISSION' | 'REVOKE_RUN'>().notNull(),
  operation_revision: bigint('operation_revision', { mode: 'number' }).notNull(), dedupe_key: varchar('dedupe_key', { length: 255 }).notNull().unique(),
  state: varchar('state', { length: 16 }).$type<'PENDING' | 'PROCESSING' | 'ACKED'>().notNull().default('PENDING'),
  claim_token: uuid('claim_token'), lease_expires_at: timestamp('lease_expires_at'), attempts: integer('attempts').notNull().default(0),
  available_at: timestamp('available_at').notNull().default(sql`(now() AT TIME ZONE 'UTC')`), last_error_code: varchar('last_error_code', { length: 100 }),
  created_at: timestamp('created_at').notNull().default(sql`(now() AT TIME ZONE 'UTC')`), updated_at: timestamp('updated_at').notNull().default(sql`(now() AT TIME ZONE 'UTC')`),
});
export const liveRuntimeReceipts = pgTable('live_runtime_receipts', {
  scope_hash: varchar('scope_hash', { length: 64 }).notNull(), action: varchar('action', { length: 64 }).notNull(), request_id: uuid('request_id').notNull(),
  body_sha256: varchar('body_sha256', { length: 64 }).notNull(),
  occurrence_id: uuid('occurrence_id').notNull().references(() => liveScheduleOccurrences.id, { onDelete: 'restrict' }),
  run_id: uuid('run_id').references(() => liveRuns.id, { onDelete: 'restrict' }),
  admission_id: uuid('admission_id').references(() => liveAdmissions.id, { onDelete: 'restrict' }),
  created_at: timestamp('created_at').notNull().defaultNow(),
}, table => ({ pk: primaryKey({ columns: [table.scope_hash, table.action, table.request_id] }) }));
export const liveAdmissionObservations = pgTable('live_admission_observations', {
  admission_id: uuid('admission_id').primaryKey().references(() => liveAdmissions.id, { onDelete: 'restrict' }),
  runtime_session_id: uuid('runtime_session_id').notNull(), sequence: bigint('sequence', { mode: 'number' }).notNull(),
  connection: varchar('connection', { length: 16 }).notNull(), subscription: varchar('subscription', { length: 16 }).notNull(),
  frame: varchar('frame', { length: 16 }).notNull(), audio: varchar('audio', { length: 16 }).notNull(),
  fallback_ready: boolean('fallback_ready').notNull(), fallback_reason: varchar('fallback_reason', { length: 160 }),
  received_at: timestamp('received_at').notNull().defaultNow(),
});
export const liveMediaDeathWitnesses = pgTable('live_media_death_witnesses', {
  id: uuid('id').primaryKey(), node_instance_id: uuid('node_instance_id').notNull().references(() => liveMediaNodes.id, { onDelete: 'restrict' }),
  authority_epoch: uuid('authority_epoch').notNull(), managed_instance_id: uuid('managed_instance_id').notNull(),
  process_start_ticks: varchar('process_start_ticks', { length: 32 }).notNull(), body_sha256: varchar('body_sha256', { length: 64 }).notNull(),
  received_at: timestamp('received_at').notNull().defaultNow(),
});

// Schedule items table
export const scheduleItems = pgTable(
  'schedule_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    schedule_id: uuid('schedule_id').notNull(),
    presentation_id: uuid('presentation_id').notNull().references(() => presentations.id, { onDelete: 'restrict' }),
    source_kind: varchar('source_kind', { length: 16 }).$type<'PRESENTATION' | 'LIVE'>().notNull().default('PRESENTATION'),
    live_session_id: uuid('live_session_id').references(() => liveSessions.id, { onDelete: 'restrict' }),
    start_at: timestamp('start_at').notNull(),
    end_at: timestamp('end_at').notNull(),
    priority: integer('priority').notNull().default(0),
    screen_ids: jsonb('screen_ids')
      .$type<string[]>()
      .notNull()
      .default([] as string[]),
    screen_group_ids: jsonb('screen_group_ids')
      .$type<string[]>()
      .notNull()
      .default([] as string[]),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    scheduleIdIdx: index('schedule_items_schedule_id_idx').on(table.schedule_id),
    liveSessionIdx: index('schedule_items_live_session_idx').on(table.live_session_id),
    sourceKindCheck: check('schedule_items_source_kind_check', sql`(${table.source_kind} = 'PRESENTATION' AND ${table.live_session_id} IS NULL) OR (${table.source_kind} = 'LIVE' AND ${table.live_session_id} IS NOT NULL)`),
    startAtIdx: index('schedule_items_start_at_idx').on(table.start_at),
  })
);

// Schedule snapshots (immutable published versions)
export const scheduleSnapshots = pgTable(
  'schedule_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    schedule_id: uuid('schedule_id').notNull(),
    payload: jsonb('payload').notNull(),
    storage_object_id: uuid('storage_object_id'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    scheduleIdIdx: index('schedule_snapshots_schedule_id_idx').on(table.schedule_id),
  })
);

// Schedule requests (approval workflow for publishes)
// Publishes (schedule publication events)
export const publishes = pgTable(
  'publishes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    schedule_id: uuid('schedule_id').notNull(),
    snapshot_id: uuid('snapshot_id').notNull(),
    published_by: uuid('published_by').notNull(),
    schedule_request_id: uuid('schedule_request_id'),
    status: publishStatusEnum('status').notNull().default('ACTIVE'),
    taken_down_at: timestamp('taken_down_at'),
    taken_down_by: uuid('taken_down_by'),
    takedown_reason: text('takedown_reason'),
    published_at: timestamp('published_at').notNull().defaultNow(),
  },
  (table) => ({
    scheduleIdIdx: index('publishes_schedule_id_idx').on(table.schedule_id),
    requestIdx: index('publishes_request_idx').on(table.schedule_request_id),
    statusIdx: index('publishes_status_idx').on(table.status),
  })
);

// Screens table
// Historical identity is retained without a cascading live-Screen reference.
export const playbackAuthority = pgTable('playback_authority', {
  screen_id: uuid('screen_id').primaryKey(),
  revision: bigint('revision', { mode: 'bigint' }).notNull().default(sql`0`),
  selection_fingerprint: text('selection_fingerprint'),
  next_check_at: timestamp('next_check_at').notNull().defaultNow(),
  last_notified_revision: bigint('last_notified_revision', { mode: 'bigint' }).notNull().default(sql`0`),
  reconciliation_lease_until: timestamp('reconciliation_lease_until'),
  updated_at: timestamp('updated_at').notNull().defaultNow(),
});
export const playbackAuthorityEpochs = pgTable('playback_authority_epochs', {
  singleton: boolean('singleton').primaryKey().default(true),
  deployment_id: text('deployment_id').notNull(),
  generation: bigint('generation', { mode: 'bigint' }).notNull(), epoch: uuid('epoch').notNull(),
});
export const playbackTransitions = pgTable('playback_transitions', {
  id: uuid('id').primaryKey(), operation_key: text('operation_key').notNull().unique(),
  schedule_request_id: uuid('schedule_request_id'), publish_ids: uuid('publish_ids').array().notNull(),
  actor_id: uuid('actor_id').notNull(), reason: text('reason'), committed_at: timestamp('committed_at').notNull(),
  latest_generation: integer('latest_generation').notNull().default(0),
}, table => ({
  requestIdx: index('playback_transitions_request_idx').on(table.schedule_request_id, table.committed_at),
  publicationsIdx: index('playback_transitions_publications_idx').on(table.publish_ids).using(sql`gin`),
}));
export const playbackTransitionTargets = pgTable('playback_transition_targets', {
  operation_id: uuid('operation_id').notNull().references(() => playbackTransitions.id, { onDelete: 'restrict' }),
  screen_id: uuid('screen_id').notNull(), generation: integer('generation').notNull(),
  // Database-derived eligibility; never renderer evidence or caller authority.
  is_current_generation: boolean('is_current_generation').notNull().default(false),
  required_revision: bigint('required_revision', { mode: 'bigint' }).notNull(), provenance: jsonb('provenance').notNull(),
  command_id: uuid('command_id'), status: text('status').notNull().default('PENDING'),
  control_accepted_at: timestamp('control_accepted_at'), renderer_applied_at: timestamp('renderer_applied_at'),
  replacement_ready_at: timestamp('replacement_ready_at'), next_attempt_at: timestamp('next_attempt_at').notNull().defaultNow(),
  attempts: integer('attempts').notNull().default(0), created_at: timestamp('created_at').notNull().defaultNow(),
}, table => ({ pk: primaryKey({ columns: [table.operation_id, table.screen_id, table.generation] }),
  eligibleIdx: index('playback_transition_targets_eligible_idx')
    .on(table.next_attempt_at, table.operation_id, table.screen_id, table.generation)
    .where(sql`${table.is_current_generation} AND ${table.status} IN ('PENDING','CONTROL_ACCEPTED') AND ${table.attempts} < 5`),
}));
export const playbackTransitionRepairs = pgTable('playback_transition_repairs', {
  operation_id: uuid('operation_id').notNull().references(() => playbackTransitions.id, { onDelete: 'restrict' }),
  idempotency_key: varchar('idempotency_key', { length: 128 }).notNull(), generation: integer('generation').notNull(),
  requested_by: uuid('requested_by').notNull(), requested_at: timestamp('requested_at').notNull().defaultNow(),
}, table => ({ pk: primaryKey({ columns: [table.operation_id, table.idempotency_key] }),
  generation: uniqueIndex('playback_transition_repairs_operation_id_generation_key').on(table.operation_id, table.generation) }));
export const playbackTransitionReceipts = pgTable('playback_transition_receipts', {
  operation_id: uuid('operation_id').notNull(), screen_id: uuid('screen_id').notNull(), generation: integer('generation').notNull(),
  phase: text('phase').notNull(), authority_generation: bigint('authority_generation', { mode: 'bigint' }).notNull(),
  authority_epoch: uuid('authority_epoch').notNull(), authority_revision: bigint('authority_revision', { mode: 'bigint' }).notNull(),
  runtime_session_id: uuid('runtime_session_id').notNull(), content_epoch: uuid('content_epoch').notNull(),
  selection: jsonb('selection').notNull(), observed_at: timestamp('observed_at').notNull().defaultNow(),
}, table => ({ pk: primaryKey({ columns: [table.operation_id, table.screen_id, table.generation, table.phase] }) }));

export const playbackAppliedReports = pgTable('playback_applied_reports', {
  publish_id: uuid('publish_id').notNull(), snapshot_id: uuid('snapshot_id').notNull(), screen_id: uuid('screen_id').notNull(),
  auth_method: text('auth_method').notNull().default('SIGNATURE_AUTHENTICATED_TRANSPORT'),
  signature_version: text('signature_version').notNull().default('v1'), body_signature_verified: boolean('body_signature_verified').notNull().default(false),
  first_received_at: timestamp('first_received_at').notNull(), last_received_at: timestamp('last_received_at').notNull(),
  first_certificate_id: uuid('first_certificate_id').notNull(), last_certificate_id: uuid('last_certificate_id').notNull(),
  first_runtime_session_id: uuid('first_runtime_session_id'), last_runtime_session_id: uuid('last_runtime_session_id'),
}, table => ({ pk: primaryKey({ columns: [table.publish_id, table.snapshot_id, table.screen_id] }),
  screenIdx: index('playback_applied_reports_screen_idx').on(table.screen_id, table.publish_id, table.snapshot_id) }));

export const screens = pgTable(
  'screens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 255 }).notNull(),
    location: varchar('location', { length: 255 }),
    aspect_ratio: varchar('aspect_ratio', { length: 50 }),
    width: integer('width'),
    height: integer('height'),
    orientation: varchar('orientation', { length: 50 }),
    device_info: jsonb('device_info'),
    status: screenStatusEnum('status').notNull().default('OFFLINE'),
    last_heartbeat_at: timestamp('last_heartbeat_at'),
    current_schedule_id: uuid('current_schedule_id'),
    current_media_id: uuid('current_media_id'),
    current_scene_id: text('current_scene_id'),
    active_slots: jsonb('active_slots')
      .notNull()
      .default(sql`'[]'::jsonb`),
    screenshot_interval_seconds: integer('screenshot_interval_seconds'),
    screenshot_enabled: boolean('screenshot_enabled').notNull().default(false),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    statusIdx: index('screens_status_idx').on(table.status),
    currentScheduleIdx: index('screens_current_schedule_idx').on(table.current_schedule_id),
    currentMediaIdx: index('screens_current_media_idx').on(table.current_media_id),
    currentSceneIdx: index('screens_current_scene_idx').on(table.current_scene_id),
  })
);

// Bounded per-screen evidence used to govern the legacy-to-signature device
// authentication rollout. These are successful authentication observations,
// not a high-cardinality request log: each screen has one continuously updated
// row for HTTP and realtime channels.
export const deviceAuthRolloutObservations = pgTable(
  'device_auth_rollout_observations',
  {
    screen_id: uuid('screen_id')
      .primaryKey()
      .references(() => screens.id, { onDelete: 'cascade' }),
    last_signed_http_at: timestamp('last_signed_http_at'),
    last_signed_socket_at: timestamp('last_signed_socket_at'),
    last_legacy_http_at: timestamp('last_legacy_http_at'),
    last_legacy_socket_at: timestamp('last_legacy_socket_at'),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    updatedAtIdx: index('device_auth_rollout_observations_updated_idx').on(table.updated_at),
  })
);

/**
 * Device-observed display state and the operator's desired selection.  The
 * legacy geometry columns on `screens` remain populated for older consumers;
 * this table is the authoritative V1 record.
 */
export const screenDisplayStates = pgTable(
  'screen_display_states',
  {
    screen_id: uuid('screen_id').primaryKey(),
    desired_selection: jsonb('desired_selection')
      .notNull()
      .default(sql`'{"mode":"PRIMARY","preferred_key":null}'::jsonb`),
    selection_version: integer('selection_version').notNull().default(1),
    active_display_key: varchar('active_display_key', { length: 255 }),
    placement: varchar('placement', { length: 32 }).notNull().default('UNVERIFIED'),
    display_profile: jsonb('display_profile'),
    profile_hash: varchar('profile_hash', { length: 64 }),
    profile_revision: integer('profile_revision').notNull().default(0),
    runtime_session_id: varchar('runtime_session_id', { length: 64 }),
    observation_seq: bigint('observation_seq', { mode: 'number' }).notNull().default(0),
    observed_at: timestamp('observed_at'),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    profileUpdatedIdx: index('screen_display_states_profile_updated_idx').on(table.updated_at),
    activeDisplayIdx: index('screen_display_states_active_display_idx').on(
      table.active_display_key
    ),
  })
);

// Screen groups table
export const screenGroups = pgTable('screen_groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 255 }).notNull(),
  description: text('description'),
  created_at: timestamp('created_at').notNull().defaultNow(),
  updated_at: timestamp('updated_at').notNull().defaultNow(),
});

// Layouts (screen mosaics)
export const layouts = pgTable(
  'layouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 255 }).notNull(),
    description: text('description'),
    aspect_ratio: varchar('aspect_ratio', { length: 50 }).notNull(),
    spec: jsonb('spec').notNull(), // normalized slots: [{id,x,y,w,h,z,fit,audio_enabled}]
    created_by: uuid('created_by').references(() => users.id, { onDelete: 'restrict' }),
    owner_scope: varchar('owner_scope', { length: 16 }).notNull().default('RESTRICTED'),
    owner_department_id: uuid('owner_department_id').references(() => departments.id, {
      onDelete: 'restrict',
    }),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    aspectIdx: index('layouts_aspect_ratio_idx').on(table.aspect_ratio),
    creatorIdx: index('layouts_created_by_idx').on(table.created_by),
    ownerIdx: index('layouts_owner_idx').on(table.owner_scope, table.owner_department_id),
    ownerScopeCheck: check(
      'layouts_owner_scope_check',
      sql`(${table.owner_scope} = 'DEPARTMENT' AND ${table.owner_department_id} IS NOT NULL) OR (${table.owner_scope} IN ('ORGANIZATION', 'RESTRICTED') AND ${table.owner_department_id} IS NULL)`
    ),
  })
);

// Schedule requests (draft/approval)
export const scheduleRequests = pgTable(
  'schedule_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    schedule_id: uuid('schedule_id').notNull(),
    schedule_payload: jsonb('schedule_payload').notNull(),
    status: scheduleRequestStatusEnum('status').notNull().default('PENDING'),
    review_notes: text('review_notes'),
    notes: text('notes'),
    reservation_token: uuid('reservation_token'),
    reservation_version: integer('reservation_version'),
    reservation_state: varchar('reservation_state', { length: 50 }),
    hold_expires_at: timestamp('hold_expires_at'),
    published_at: timestamp('published_at'),
    taken_down_at: timestamp('taken_down_at'),
    taken_down_by: uuid('taken_down_by'),
    takedown_reason: text('takedown_reason'),
    requested_by: uuid('requested_by').notNull(),
    reviewed_by: uuid('reviewed_by'),
    reviewed_at: timestamp('reviewed_at'),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    statusIdx: index('schedule_requests_status_idx').on(table.status),
    scheduleIdx: index('schedule_requests_schedule_id_idx').on(table.schedule_id),
    requesterIdx: index('schedule_requests_requested_by_idx').on(table.requested_by),
    reservationStateIdx: index('schedule_requests_reservation_state_idx').on(
      table.reservation_state
    ),
  })
);

export const scheduleReservations = pgTable(
  'schedule_reservations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    screen_id: uuid('screen_id').notNull(),
    schedule_id: uuid('schedule_id').notNull(),
    schedule_item_id: uuid('schedule_item_id').notNull(),
    schedule_request_id: uuid('schedule_request_id'),
    owner_user_id: uuid('owner_user_id').notNull(),
    state: scheduleReservationStateEnum('state').notNull(),
    start_at: timestamp('start_at').notNull(),
    end_at: timestamp('end_at').notNull(),
    hold_expires_at: timestamp('hold_expires_at'),
    reservation_token: uuid('reservation_token').notNull(),
    reservation_version: integer('reservation_version').notNull().default(1),
    publish_id: uuid('publish_id'),
    approved_at: timestamp('approved_at'),
    published_at: timestamp('published_at'),
    released_at: timestamp('released_at'),
    release_reason: text('release_reason'),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    screenWindowIdx: index('schedule_reservations_screen_window_idx').on(
      table.screen_id,
      table.start_at,
      table.end_at
    ),
    requestIdx: index('schedule_reservations_request_idx').on(table.schedule_request_id),
    scheduleIdx: index('schedule_reservations_schedule_idx').on(table.schedule_id),
    publishIdx: index('schedule_reservations_publish_idx').on(table.publish_id),
    stateExpiryIdx: index('schedule_reservations_state_expiry_idx').on(
      table.state,
      table.hold_expires_at
    ),
  })
);

// Screen group members table
export const screenGroupMembers = pgTable(
  'screen_group_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    group_id: uuid('group_id').notNull(),
    screen_id: uuid('screen_id').notNull(),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    groupIdIdx: index('screen_group_members_group_id_idx').on(table.group_id),
    screenIdIdx: index('screen_group_members_screen_id_idx').on(table.screen_id),
  })
);

// Device certificates (mTLS)
export const deviceCertificates = pgTable(
  'device_certificates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    screen_id: uuid('screen_id').notNull(),
    serial: varchar('serial', { length: 255 }).notNull().unique(),
    certificate_pem: text('certificate_pem').notNull(),
    public_key_pem: text('public_key_pem'),
    auth_version: varchar('auth_version', { length: 32 }).notNull().default('legacy'),
    is_revoked: boolean('is_revoked').notNull().default(false),
    expires_at: timestamp('expires_at').notNull(),
    created_at: timestamp('created_at').notNull().defaultNow(),
    revoked_at: timestamp('revoked_at'),
  },
  (table) => ({
    screenIdIdx: index('device_certificates_screen_id_idx').on(table.screen_id),
    serialIdx: uniqueIndex('device_certificates_serial_idx').on(table.serial),
    expiresAtIdx: index('device_certificates_expires_at_idx').on(table.expires_at),
  })
);

// Device commands
export const deviceCommands = pgTable(
  'device_commands',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    screen_id: uuid('screen_id').notNull(),
    type: commandTypeEnum('type').notNull(),
    status: commandStatusEnum('status').notNull().default('PENDING'),
    payload: jsonb('payload'),
    delivery_token: uuid('delivery_token'),
    claimed_at: timestamp('claimed_at'),
    acknowledged_at: timestamp('acknowledged_at'),
    delivery_attempts: integer('delivery_attempts').notNull().default(0),
    priority: integer('priority').notNull().default(0),
    expires_at: timestamp('expires_at'),
    lease_expires_at: timestamp('lease_expires_at'),
    attempt_count: integer('attempt_count').notNull().default(0),
    max_attempts: integer('max_attempts').notNull().default(5),
    last_error: text('last_error'),
    result_payload: jsonb('result_payload'),
    correlation_id: uuid('correlation_id'),
    idempotency_key: text('idempotency_key'),
    desired_snapshot_id: uuid('desired_snapshot_id'),
    desired_default_media_version: text('desired_default_media_version'),
    desired_emergency_version: text('desired_emergency_version'),
    completed_at: timestamp('completed_at'),
    cancelled_at: timestamp('cancelled_at'),
    dead_lettered_at: timestamp('dead_lettered_at'),
    created_by: uuid('created_by').notNull(),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    screenIdIdx: index('device_commands_screen_id_idx').on(table.screen_id),
    statusIdx: index('device_commands_status_idx').on(table.status),
    deliveryTokenIdx: index('device_commands_delivery_token_idx').on(table.delivery_token),
    claimStateIdx: index('device_commands_claim_state_idx').on(
      table.screen_id,
      table.status,
      table.claimed_at
    ),
    lifecycleClaimIdx: index('device_commands_lifecycle_claim_idx').on(
      table.screen_id,
      table.status,
      table.priority,
      table.created_at
    ),
    expiresAtIdx: index('device_commands_expires_at_idx').on(table.expires_at),
    leaseExpiresAtIdx: index('device_commands_lease_expires_at_idx').on(table.lease_expires_at),
    correlationIdIdx: index('device_commands_correlation_id_idx').on(table.correlation_id),
    idempotencyKeyIdx: uniqueIndex('device_commands_screen_idempotency_key_idx')
      .on(table.screen_id, table.idempotency_key)
      .where(sql`idempotency_key IS NOT NULL`),
  })
);

export const deviceCommandStatusHistory = pgTable(
  'device_command_status_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    command_id: uuid('command_id').notNull(),
    screen_id: uuid('screen_id').notNull(),
    old_status: commandStatusEnum('old_status'),
    new_status: commandStatusEnum('new_status').notNull(),
    reason: text('reason'),
    attempt_count: integer('attempt_count'),
    delivery_token: uuid('delivery_token'),
    metadata: jsonb('metadata'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    commandIdIdx: index('device_command_status_history_command_id_idx').on(
      table.command_id,
      table.created_at
    ),
    screenIdIdx: index('device_command_status_history_screen_id_idx').on(
      table.screen_id,
      table.created_at
    ),
  })
);

export const commandOutbox = pgTable(
  'command_outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    screen_id: uuid('screen_id').notNull(),
    command_id: uuid('command_id'),
    event_type: varchar('event_type', { length: 80 }).notNull(),
    reason: text('reason'),
    payload: jsonb('payload'),
    status: varchar('status', { length: 40 }).notNull().default('PENDING'),
    priority: integer('priority').notNull().default(0),
    available_at: timestamp('available_at').notNull().defaultNow(),
    next_attempt_at: timestamp('next_attempt_at'),
    attempt_count: integer('attempt_count').notNull().default(0),
    max_attempts: integer('max_attempts').notNull().default(5),
    dispatched_at: timestamp('dispatched_at'),
    last_error: text('last_error'),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    pendingIdx: index('command_outbox_pending_idx').on(
      table.status,
      table.available_at,
      table.priority,
      table.created_at
    ),
    screenIdx: index('command_outbox_screen_id_idx').on(table.screen_id, table.created_at),
    commandIdx: index('command_outbox_command_id_idx').on(table.command_id),
    nextAttemptIdx: index('command_outbox_next_attempt_idx').on(
      table.status,
      table.next_attempt_at
    ),
  })
);

export const deviceDesiredState = pgTable(
  'device_desired_state',
  {
    screen_id: uuid('screen_id').primaryKey(),
    snapshot_id: uuid('snapshot_id'),
    default_media_version: text('default_media_version'),
    emergency_version: text('emergency_version'),
    live_version: text('live_version'),
    command_version: bigint('command_version', { mode: 'number' }).notNull().default(0),
    state_version: bigint('state_version', { mode: 'number' }).notNull().default(1),
    last_command_id: uuid('last_command_id'),
    last_command_type: varchar('last_command_type', { length: 80 }),
    last_command_reason: text('last_command_reason'),
    last_changed_reason: text('last_changed_reason'),
    metadata: jsonb('metadata'),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    updatedAtIdx: index('device_desired_state_updated_at_idx').on(table.updated_at),
    snapshotIdx: index('device_desired_state_snapshot_id_idx').on(table.snapshot_id),
  })
);

export const deviceDesiredStateHistory = pgTable(
  'device_desired_state_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    screen_id: uuid('screen_id').notNull(),
    state_version: bigint('state_version', { mode: 'number' }).notNull(),
    command_version: bigint('command_version', { mode: 'number' }).notNull(),
    snapshot_id: uuid('snapshot_id'),
    default_media_version: text('default_media_version'),
    emergency_version: text('emergency_version'),
    live_version: text('live_version'),
    command_id: uuid('command_id'),
    reason: text('reason'),
    metadata: jsonb('metadata'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    screenVersionIdx: index('device_desired_state_history_screen_version_idx').on(
      table.screen_id,
      table.state_version
    ),
    commandIdx: index('device_desired_state_history_command_id_idx').on(table.command_id),
    createdAtIdx: index('device_desired_state_history_created_at_idx').on(table.created_at),
  })
);

export const mediaCacheReports = pgTable(
  'media_cache_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    screen_id: uuid('screen_id').notNull(),
    media_id: text('media_id'),
    event_type: varchar('event_type', { length: 80 }).notNull(),
    severity: varchar('severity', { length: 20 }).notNull().default('ERROR'),
    source: varchar('source', { length: 80 }),
    status: varchar('status', { length: 40 }).notNull().default('OPEN'),
    error_code: varchar('error_code', { length: 80 }),
    http_status: integer('http_status'),
    message: text('message'),
    cache_key: text('cache_key'),
    url_host: text('url_host'),
    url_path_hash: text('url_path_hash'),
    snapshot_id: uuid('snapshot_id'),
    schedule_id: uuid('schedule_id'),
    default_media_version: text('default_media_version'),
    playback_mode: varchar('playback_mode', { length: 40 }),
    attempt_count: integer('attempt_count').notNull().default(1),
    metadata: jsonb('metadata'),
    reported_at: timestamp('reported_at').notNull(),
    received_at: timestamp('received_at').notNull().defaultNow(),
    resolved_at: timestamp('resolved_at'),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    screenReportedIdx: index('media_cache_reports_screen_reported_idx').on(
      table.screen_id,
      table.reported_at
    ),
    mediaReportedIdx: index('media_cache_reports_media_reported_idx').on(
      table.media_id,
      table.reported_at
    ),
    statusSeverityReportedIdx: index('media_cache_reports_status_severity_reported_idx').on(
      table.status,
      table.severity,
      table.reported_at
    ),
    eventReportedIdx: index('media_cache_reports_event_reported_idx').on(
      table.event_type,
      table.reported_at
    ),
  })
);

// Heartbeats (device telemetry)
export const heartbeats = pgTable(
  'heartbeats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    screen_id: uuid('screen_id').notNull(),
    status: varchar('status', { length: 20 }),
    storage_object_id: uuid('storage_object_id'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    screenIdIdx: index('heartbeats_screen_id_idx').on(table.screen_id),
    createdAtIdx: index('heartbeats_created_at_idx').on(table.created_at),
    storageObjectIdx: uniqueIndex('heartbeats_storage_object_id_idx').on(table.storage_object_id),
  })
);

// Server-received availability state. An open row has ended_at = NULL. The
// partial uniqueness constraint that permits only one open row per Screen is
// installed by migration 0052.
export const screenAvailabilityIntervals = pgTable(
  'screen_availability_intervals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    screen_id: uuid('screen_id').notNull(),
    state: varchar('state', { length: 16 }).notNull(),
    source: varchar('source', { length: 32 }).notNull(),
    started_at: timestamp('started_at').notNull(),
    ended_at: timestamp('ended_at'),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    screenStartedIdx: index('screen_availability_screen_started_idx').on(table.screen_id, table.started_at),
    rangeIdx: index('screen_availability_range_idx').on(table.started_at, table.ended_at),
  })
);

// One bounded row per API node and 30-second bucket. Reports use gaps between
// these server-received checkpoints as unknown time rather than blaming every
// player for an outage of the backend or its database.
export const backendReadinessCheckpoints = pgTable(
  'backend_readiness_checkpoints',
  {
    id: varchar('id', { length: 256 }).primaryKey(),
    deployment_id: varchar('deployment_id', { length: 128 }).notNull(),
    server_id: varchar('server_id', { length: 128 }).notNull(),
    observed_at: timestamp('observed_at').notNull(),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    observedIdx: index('backend_readiness_observed_idx').on(table.observed_at),
  })
);

// Proof of Play (PoP)
export const proofOfPlay = pgTable(
  'proof_of_play',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    screen_id: uuid('screen_id').notNull(),
    media_id: uuid('media_id'),
    presentation_id: uuid('presentation_id'),
    schedule_id: uuid('schedule_id'),
    publish_id: uuid('publish_id'),
    scene_id: text('scene_id'),
    slot_id: varchar('slot_id', { length: 255 }),
    item_id: text('item_id'),
    page_number: integer('page_number'),
    playback_instance_id: uuid('playback_instance_id'),
    started_at: timestamp('started_at').notNull(),
    ended_at: timestamp('ended_at'),
    completed: boolean('completed'),
    storage_object_id: uuid('storage_object_id'),
    idempotency_key: varchar('idempotency_key', { length: 64 }).notNull(),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    screenIdIdx: index('proof_of_play_screen_id_idx').on(table.screen_id),
    createdAtIdx: index('proof_of_play_created_at_idx').on(table.created_at),
    playbackInstanceIdx: index('proof_of_play_playback_instance_idx').on(
      table.playback_instance_id
    ),
    scheduleIdx: index('proof_of_play_schedule_id_idx').on(table.schedule_id),
    publishIdx: index('proof_of_play_publish_id_idx').on(table.publish_id),
    idempotencyIdx: uniqueIndex('proof_of_play_idempotency_key_idx').on(table.idempotency_key),
  })
);

// Screenshots
export const screenshots = pgTable(
  'screenshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    screen_id: uuid('screen_id').notNull(),
    storage_object_id: uuid('storage_object_id').notNull(),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    screenIdIdx: index('screenshots_screen_id_idx').on(table.screen_id),
    storageObjectIdx: uniqueIndex('screenshots_storage_object_id_idx').on(table.storage_object_id),
  })
);

// Requests (Kanban)
export const requests = pgTable(
  'requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: varchar('title', { length: 255 }).notNull(),
    description: text('description'),
    status: requestStatusEnum('status').notNull().default('OPEN'),
    priority: varchar('priority', { length: 20 }).default('MEDIUM'),
    created_by: uuid('created_by').notNull(),
    assigned_to: uuid('assigned_to'),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    createdByIdx: index('requests_created_by_idx').on(table.created_by),
    statusIdx: index('requests_status_idx').on(table.status),
  })
);

// Request status history
export const requestStatusHistory = pgTable(
  'request_status_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    request_id: uuid('request_id').notNull(),
    old_status: requestStatusEnum('old_status'),
    new_status: requestStatusEnum('new_status').notNull(),
    changed_by: uuid('changed_by').notNull(),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    requestIdIdx: index('request_status_history_request_id_idx').on(table.request_id),
  })
);

// Request messages (chat)
export const requestMessages = pgTable(
  'request_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    request_id: uuid('request_id').notNull(),
    author_id: uuid('author_id').notNull(),
    content: text('content').notNull(),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    requestIdIdx: index('request_messages_request_id_idx').on(table.request_id),
  })
);

// Request attachments
export const requestAttachments = pgTable(
  'request_attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    request_id: uuid('request_id').notNull(),
    message_id: uuid('message_id'),
    storage_object_id: uuid('storage_object_id').notNull(),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    requestIdIdx: index('request_attachments_request_id_idx').on(table.request_id),
  })
);

// Notifications
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    user_id: uuid('user_id').notNull(),
    title: varchar('title', { length: 255 }).notNull(),
    message: text('message'),
    type: varchar('type', { length: 32 }).notNull().default('INFO'),
    data: jsonb('data'),
    is_read: boolean('is_read').notNull().default(false),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    userIdIdx: index('notifications_user_id_idx').on(table.user_id),
    isReadIdx: index('notifications_is_read_idx').on(table.is_read),
    createdAtIdx: index('notifications_created_at_idx').on(table.created_at),
    userUnreadIdx: index('notifications_user_unread_idx')
      .on(table.user_id)
      .where(sql`${table.is_read} = false`),
  })
);

export const userNotificationCounters = pgTable(
  'user_notification_counters',
  {
    user_id: uuid('user_id').primaryKey().notNull(),
    unread_total: integer('unread_total').notNull().default(0),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  () => ({})
);

// Audit logs
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    user_id: uuid('user_id'),
    action: varchar('action', { length: 100 }).notNull(),
    entity_type: varchar('entity_type', { length: 100 }).notNull(),
    entity_id: uuid('entity_id'),
    ip_address: varchar('ip_address', { length: 45 }),
    storage_object_id: uuid('storage_object_id'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    userIdIdx: index('audit_logs_user_id_idx').on(table.user_id),
    createdAtIdx: index('audit_logs_created_at_idx').on(table.created_at),
  })
);

// System logs
export const systemLogs = pgTable(
  'system_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    level: varchar('level', { length: 20 }).notNull(),
    message: text('message').notNull(),
    context: jsonb('context'),
    storage_object_id: uuid('storage_object_id'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    levelIdx: index('system_logs_level_idx').on(table.level),
    createdAtIdx: index('system_logs_created_at_idx').on(table.created_at),
  })
);

// Login attempts
export const loginAttempts = pgTable(
  'login_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: varchar('email', { length: 255 }).notNull(),
    success: boolean('success').notNull(),
    ip_address: varchar('ip_address', { length: 45 }),
    storage_object_id: uuid('storage_object_id'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    emailIdx: index('login_attempts_email_idx').on(table.email),
    createdAtIdx: index('login_attempts_created_at_idx').on(table.created_at),
  })
);

// Log archives
export const logArchives = pgTable(
  'log_archives',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    log_type: varchar('log_type', { length: 50 }).notNull(),
    window_start: timestamp('window_start').notNull(),
    window_end: timestamp('window_end').notNull(),
    record_count: integer('record_count').notNull(),
    storage_object_id: uuid('storage_object_id').notNull(),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    logTypeIdx: index('log_archives_log_type_idx').on(table.log_type),
  })
);

// Emergency status
export const emergencyStatus = pgTable('emergency_status', {
  id: uuid('id').primaryKey().defaultRandom(),
  is_active: boolean('is_active').notNull().default(false),
  triggered_by: uuid('triggered_by'),
  triggered_at: timestamp('triggered_at'),
  cleared_by: uuid('cleared_by'),
  cleared_at: timestamp('cleared_at'),
  updated_at: timestamp('updated_at').notNull().defaultNow(),
});

// Production deployment lifecycle state. This is intentionally separate from
// application settings so an installer can make a deterministic decision
// about whether a database is fresh, adopted, or already bootstrapped.
export const productionBootstrapStates = pgTable('production_bootstrap_states', {
  id: varchar('id', { length: 64 }).primaryKey(),
  bootstrap_version: varchar('bootstrap_version', { length: 64 }).notNull(),
  admin_user_id: uuid('admin_user_id').notNull(),
  release_id: varchar('release_id', { length: 128 }).notNull(),
  completed_at: timestamp('completed_at').notNull().defaultNow(),
  updated_at: timestamp('updated_at').notNull().defaultNow(),
});

// Immutable migration history for production deployment. The deployment
// runner owns writes to this table; application code only exposes its shape
// for diagnostics and operational tooling.
export const schemaMigrations = pgTable('darshan_schema_migrations', {
  migration_id: varchar('migration_id', { length: 255 }).primaryKey(),
  checksum_sha256: varchar('checksum_sha256', { length: 64 }).notNull(),
  release_id: varchar('release_id', { length: 128 }).notNull(),
  applied_method: varchar('applied_method', { length: 16 }).notNull().default('APPLIED'),
  approval_ticket: varchar('approval_ticket', { length: 128 }),
  execution_state: varchar('execution_state', { length: 16 }).notNull().default('SUCCEEDED'),
  duration_ms: integer('duration_ms').notNull().default(0),
  applied_at: timestamp('applied_at').notNull().defaultNow(),
});

// One row per worker identity keeps readiness data bounded while allowing an
// API process to reject a deployment whose worker is stale or from another release.
export const workerRuntimeHeartbeats = pgTable(
  'worker_runtime_heartbeats',
  {
    id: varchar('id', { length: 256 }).primaryKey(),
    deployment_id: varchar('deployment_id', { length: 128 }).notNull(),
    server_id: varchar('server_id', { length: 128 }).notNull(),
    release_id: varchar('release_id', { length: 128 }).notNull(),
    observed_at: timestamp('observed_at').notNull().defaultNow(),
    started_at: timestamp('started_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    deploymentUpdatedIdx: index('worker_runtime_heartbeats_deployment_updated_idx').on(
      table.deployment_id,
      table.updated_at
    ),
  })
);

// Emergency types (admin-defined templates)
export const emergencyTypes = pgTable(
  'emergency_types',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 255 }).notNull(),
    description: text('description'),
    message: text('message').notNull(),
    severity: varchar('severity', { length: 20 }).notNull().default('HIGH'),
    media_id: uuid('media_id'),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    nameIdx: uniqueIndex('emergency_types_name_idx').on(table.name),
    severityIdx: index('emergency_types_severity_idx').on(table.severity),
  })
);

// Settings
export const settings = pgTable('settings', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: varchar('key', { length: 255 }).notNull().unique(),
  value: jsonb('value'),
  created_at: timestamp('created_at').notNull().defaultNow(),
  updated_at: timestamp('updated_at').notNull().defaultNow(),
});

export const backupRuns = pgTable(
  'backup_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    trigger_type: varchar('trigger_type', { length: 20 }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('PENDING'),
    triggered_by: uuid('triggered_by'),
    started_at: timestamp('started_at'),
    completed_at: timestamp('completed_at'),
    error_message: text('error_message'),
    files: jsonb('files').$type<
      Array<{
        bucket: string;
        object_key: string;
        name: string;
        size: number;
        content_type: string;
        storage_object_id: string;
      }>
    >(),
    // The independently operated repository is the authoritative disaster
    // recovery copy. Keep only its non-secret, checksummed manifest metadata
    // in Postgres; the actual archive bytes do not live on this VM.
    off_host_manifest: jsonb('off_host_manifest').$type<{
      version: 1;
      run_id: string;
      created_at: string;
      release_id: string;
      off_host_uri: string;
      off_host_endpoint: string;
      backup_interval_hours: number;
      retention_days: number;
      manifest_key: string;
      files: Array<{
        name: string;
        object_key: string;
        size: number;
        sha256: string;
        content_type: string;
      }>;
    }>(),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    statusIdx: index('backup_runs_status_idx').on(table.status),
    createdAtIdx: index('backup_runs_created_at_idx').on(table.created_at),
  })
);

// API Keys
export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 255 }).notNull(),
    scopes: text('scopes').array(),
    roles: text('roles').array(),
    token_prefix: varchar('token_prefix', { length: 12 }).notNull(),
    secret_hash: varchar('secret_hash', { length: 255 }).notNull(),
    created_by: uuid('created_by').notNull(),
    expires_at: timestamp('expires_at'),
    is_revoked: boolean('is_revoked').notNull().default(false),
    last_used_at: timestamp('last_used_at'),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    prefixIdx: uniqueIndex('api_keys_token_prefix_idx').on(table.token_prefix),
    createdByIdx: index('api_keys_created_by_idx').on(table.created_by),
    expiresAtIdx: index('api_keys_expires_at_idx').on(table.expires_at),
  })
);

// Webhook subscriptions
export const webhookSubscriptions = pgTable(
  'webhook_subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 255 }).notNull(),
    event_types: text('event_types').array().notNull(),
    target_url: varchar('target_url', { length: 2048 }).notNull(),
    secret: varchar('secret', { length: 255 }).notNull(),
    headers: jsonb('headers').$type<Record<string, string> | null>(),
    is_active: boolean('is_active').notNull().default(true),
    last_status: varchar('last_status', { length: 50 }),
    last_status_at: timestamp('last_status_at'),
    created_by: uuid('created_by').notNull(),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    createdByIdx: index('webhook_subscriptions_created_by_idx').on(table.created_by),
    activeIdx: index('webhook_subscriptions_is_active_idx').on(table.is_active),
  })
);

// Legacy SSO storage retained for migration compatibility and the read-only
// release preflight. This branch has no SSO runtime or management API.
export const ssoConfigs = pgTable(
  'sso_configs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: varchar('provider', { length: 50 }).notNull().default('oidc'),
    issuer: varchar('issuer', { length: 255 }).notNull(),
    client_id: varchar('client_id', { length: 255 }).notNull(),
    client_secret: varchar('client_secret', { length: 255 }).notNull(),
    authorization_url: varchar('authorization_url', { length: 512 }),
    token_url: varchar('token_url', { length: 512 }),
    jwks_url: varchar('jwks_url', { length: 512 }),
    redirect_uri: varchar('redirect_uri', { length: 512 }),
    scopes: text('scopes').array(),
    is_active: boolean('is_active').notNull().default(false),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    activeIdx: index('sso_configs_is_active_idx').on(table.is_active),
  })
);

// Conversations (1:1 threads)
export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    participant_a: uuid('participant_a').notNull(),
    participant_b: uuid('participant_b').notNull(),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    participantsIdx: uniqueIndex('conversations_participants_idx').on(
      table.participant_a,
      table.participant_b
    ),
  })
);

export const conversationMessages = pgTable(
  'conversation_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversation_id: uuid('conversation_id').notNull(),
    author_id: uuid('author_id').notNull(),
    content: text('content').notNull(),
    attachments: jsonb('attachments'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    conversationIdx: index('conversation_messages_conversation_idx').on(table.conversation_id),
    authorIdx: index('conversation_messages_author_idx').on(table.author_id),
  })
);

export const conversationReads = pgTable(
  'conversation_reads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversation_id: uuid('conversation_id').notNull(),
    user_id: uuid('user_id').notNull(),
    last_read_at: timestamp('last_read_at'),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    conversationUserIdx: uniqueIndex('conversation_reads_conversation_user_idx').on(
      table.conversation_id,
      table.user_id
    ),
  })
);

export const chatConversations = pgTable(
  'chat_conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: chatConversationTypeEnum('type').notNull(),
    dm_pair_key: varchar('dm_pair_key', { length: 255 }),
    title: varchar('title', { length: 255 }),
    topic: text('topic'),
    purpose: text('purpose'),
    created_by: uuid('created_by').notNull(),
    state: chatConversationStateEnum('state').notNull().default('ACTIVE'),
    invite_policy: chatInvitePolicyEnum('invite_policy').notNull().default('ANY_MEMBER_CAN_INVITE'),
    last_seq: bigint('last_seq', { mode: 'number' }).notNull().default(0),
    metadata: jsonb('metadata').notNull().default({}),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
    archived_at: timestamp('archived_at'),
    deleted_at: timestamp('deleted_at'),
  },
  (table) => ({
    // Keep DM pair uniqueness for non-deleted rows; DELETED tombstones may coexist for audit/history.
    dmPairIdx: uniqueIndex('chat_conversations_dm_pair_key_active_idx')
      .on(table.dm_pair_key)
      .where(sql`"type" = 'DM' AND "state" <> 'DELETED'`),
    stateTypeIdx: index('chat_conversations_state_type_idx').on(table.state, table.type),
    updatedAtIdx: index('chat_conversations_updated_at_idx').on(table.updated_at),
  })
);

export const chatMembers = pgTable(
  'chat_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversation_id: uuid('conversation_id').notNull(),
    user_id: uuid('user_id').notNull(),
    role: chatMemberRoleEnum('role').notNull().default('MEMBER'),
    is_system: boolean('is_system').notNull().default(false),
    joined_at: timestamp('joined_at').notNull().defaultNow(),
    left_at: timestamp('left_at'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    conversationUserIdx: uniqueIndex('chat_members_conversation_user_idx').on(
      table.conversation_id,
      table.user_id
    ),
    userIdx: index('chat_members_user_idx').on(table.user_id),
    conversationIdx: index('chat_members_conversation_idx').on(table.conversation_id),
  })
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversation_id: uuid('conversation_id').notNull(),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    sender_id: uuid('sender_id').notNull(),
    body_text: text('body_text'),
    body_rich: jsonb('body_rich'),
    also_to_channel: boolean('also_to_channel').notNull().default(false),
    reply_to_message_id: uuid('reply_to_message_id'),
    thread_root_id: uuid('thread_root_id'),
    thread_reply_count: integer('thread_reply_count').notNull().default(0),
    created_at: timestamp('created_at').notNull().defaultNow(),
    edited_at: timestamp('edited_at'),
    deleted_at: timestamp('deleted_at'),
  },
  (table) => ({
    conversationSeqUniqueIdx: uniqueIndex('chat_messages_conversation_seq_idx').on(
      table.conversation_id,
      table.seq
    ),
    conversationIdx: index('chat_messages_conversation_idx').on(table.conversation_id),
    replyToIdx: index('chat_messages_reply_to_idx').on(table.reply_to_message_id),
    threadRootIdx: index('chat_messages_thread_root_idx').on(table.thread_root_id),
  })
);

export const chatPins = pgTable(
  'chat_pins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversation_id: uuid('conversation_id').notNull(),
    message_id: uuid('message_id').notNull(),
    pinned_by: uuid('pinned_by').notNull(),
    pinned_at: timestamp('pinned_at').notNull().defaultNow(),
  },
  (table) => ({
    conversationMessageIdx: uniqueIndex('chat_pins_conversation_message_idx').on(
      table.conversation_id,
      table.message_id
    ),
    conversationIdx: index('chat_pins_conversation_idx').on(table.conversation_id),
    messageIdx: index('chat_pins_message_idx').on(table.message_id),
  })
);

export const chatAttachments = pgTable(
  'chat_attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    message_id: uuid('message_id').notNull(),
    media_asset_id: uuid('media_asset_id').notNull(),
    kind: varchar('kind', { length: 50 }),
    ord: integer('ord').notNull().default(0),
    metadata: jsonb('metadata'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    messageMediaIdx: uniqueIndex('chat_attachments_message_media_idx').on(
      table.message_id,
      table.media_asset_id
    ),
    mediaIdx: index('chat_attachments_media_idx').on(table.media_asset_id),
    messageIdx: index('chat_attachments_message_idx').on(table.message_id),
  })
);

export const chatBookmarks = pgTable(
  'chat_bookmarks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversation_id: uuid('conversation_id').notNull(),
    type: chatBookmarkTypeEnum('type').notNull(),
    label: varchar('label', { length: 255 }).notNull(),
    emoji: varchar('emoji', { length: 32 }),
    url: text('url'),
    media_asset_id: uuid('media_asset_id'),
    message_id: uuid('message_id'),
    created_by: uuid('created_by').notNull(),
    share_authorized_at: timestamp('share_authorized_at'),
    metadata: jsonb('metadata'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    conversationIdx: index('chat_bookmarks_conversation_idx').on(table.conversation_id),
    messageIdx: index('chat_bookmarks_message_idx').on(table.message_id),
    mediaIdx: index('chat_bookmarks_media_idx').on(table.media_asset_id),
    creatorIdx: index('chat_bookmarks_created_by_idx').on(table.created_by),
  })
);

export const chatReactions = pgTable(
  'chat_reactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    message_id: uuid('message_id').notNull(),
    user_id: uuid('user_id').notNull(),
    emoji: varchar('emoji', { length: 64 }).notNull(),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    messageUserEmojiIdx: uniqueIndex('chat_reactions_message_user_emoji_idx').on(
      table.message_id,
      table.user_id,
      table.emoji
    ),
    messageIdx: index('chat_reactions_message_idx').on(table.message_id),
  })
);

export const chatReceipts = pgTable(
  'chat_receipts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversation_id: uuid('conversation_id').notNull(),
    user_id: uuid('user_id').notNull(),
    last_read_seq: bigint('last_read_seq', { mode: 'number' }).notNull().default(0),
    last_delivered_seq: bigint('last_delivered_seq', { mode: 'number' }).notNull().default(0),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    conversationUserIdx: uniqueIndex('chat_receipts_conversation_user_idx').on(
      table.conversation_id,
      table.user_id
    ),
    userIdx: index('chat_receipts_user_idx').on(table.user_id),
  })
);

export const chatModeration = pgTable(
  'chat_moderation',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversation_id: uuid('conversation_id').notNull(),
    user_id: uuid('user_id').notNull(),
    muted_until: timestamp('muted_until'),
    banned_until: timestamp('banned_until'),
    reason: text('reason'),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    conversationUserIdx: uniqueIndex('chat_moderation_conversation_user_idx').on(
      table.conversation_id,
      table.user_id
    ),
    userIdx: index('chat_moderation_user_idx').on(table.user_id),
  })
);

export const chatMessageRevisions = pgTable(
  'chat_message_revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    message_id: uuid('message_id').notNull(),
    editor_id: uuid('editor_id').notNull(),
    action: chatRevisionActionEnum('action').notNull(),
    old_body_text: text('old_body_text'),
    old_body_rich: jsonb('old_body_rich'),
    new_body_text: text('new_body_text'),
    new_body_rich: jsonb('new_body_rich'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    messageIdx: index('chat_message_revisions_message_idx').on(table.message_id, table.created_at),
    editorIdx: index('chat_message_revisions_editor_idx').on(table.editor_id, table.created_at),
  })
);

// Publish targets for schedule publishes
export const publishTargets = pgTable(
  'publish_targets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    publish_id: uuid('publish_id').notNull(),
    screen_id: uuid('screen_id'),
    screen_group_id: uuid('screen_group_id'),
    resolved_screen_ids: uuid('resolved_screen_ids').array().notNull().default([] as string[]),
    status: varchar('status', { length: 50 }).notNull().default('PENDING'),
    error: text('error'),
    applied_at: timestamp('applied_at'),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    publishIdx: index('publish_targets_publish_id_idx').on(table.publish_id),
    screenIdx: index('publish_targets_screen_id_idx').on(table.screen_id),
  })
);

// Device pairings (for backward compatibility with repositories)
export const devicePairings = pgTable(
  'device_pairings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    device_id: uuid('device_id'),
    pairing_code: varchar('pairing_code', { length: 255 }).notNull(),
    used: boolean('used').notNull().default(false),
    used_at: timestamp('used_at'),
    retired_reason: varchar('retired_reason', { length: 40 }),
    renewal_request_id: uuid('renewal_request_id'),
    generation: integer('generation'),
    expires_at: timestamp('expires_at').notNull(),
    width: integer('width'),
    height: integer('height'),
    aspect_ratio: varchar('aspect_ratio', { length: 50 }),
    orientation: varchar('orientation', { length: 50 }),
    model: varchar('model', { length: 255 }),
    codecs: varchar('codecs', { length: 255 }).array(),
    device_info: jsonb('device_info'),
    created_at: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    activeCodeIdx: uniqueIndex('device_pairings_active_code_idx')
      .on(table.pairing_code)
      .where(sql`${table.used} = false`),
    activeDeviceIdx: uniqueIndex('device_pairings_active_device_idx')
      .on(table.device_id)
      .where(sql`${table.used} = false AND ${table.device_id} IS NOT NULL`),
    renewalRequestIdx: uniqueIndex('device_pairings_renewal_request_idx')
      .on(table.device_id, table.renewal_request_id)
      .where(sql`${table.renewal_request_id} IS NOT NULL`),
  })
);

export const devicePairingSessions = pgTable('device_pairing_sessions', {
  device_id: uuid('device_id').primaryKey(),
  credential_hash: varchar('credential_hash', { length: 64 }).notNull().unique(),
  generation: integer('generation').notNull().default(0),
  revoked_at: timestamp('revoked_at'),
  created_at: timestamp('created_at').notNull().defaultNow(),
});

// Emergencies (for backward compatibility with repositories)
export const emergencies = pgTable('emergencies', {
  id: uuid('id').primaryKey().defaultRandom(),
  emergency_type_id: uuid('emergency_type_id'),
  message: text('message').notNull(),
  priority: varchar('priority', { length: 20 }).notNull().default('HIGH'),
  media_id: uuid('media_id'),
  screen_ids: jsonb('screen_ids')
    .$type<string[]>()
    .notNull()
    .default([] as string[]),
  screen_group_ids: jsonb('screen_group_ids')
    .$type<string[]>()
    .notNull()
    .default([] as string[]),
  target_all: boolean('target_all').notNull().default(false),
  idempotency_key: varchar('idempotency_key', { length: 255 }),
  request_fingerprint: varchar('request_fingerprint', { length: 64 }),
  transition_version: integer('transition_version').notNull().default(1),
  expires_at: timestamp('expires_at'),
  audit_note: text('audit_note'),
  is_active: boolean('is_active').notNull().default(true),
  triggered_by: uuid('triggered_by'),
  triggered_at: timestamp('triggered_at').notNull().defaultNow(),
  cleared_by: uuid('cleared_by'),
  cleared_at: timestamp('cleared_at'),
  clear_reason: text('clear_reason'),
  created_at: timestamp('created_at').notNull().defaultNow(),
  updated_at: timestamp('updated_at').notNull().defaultNow(),
}, (table) => ({
  triggerIdempotencyIdx: uniqueIndex('emergencies_trigger_user_idempotency_idx')
    .on(table.triggered_by, table.idempotency_key)
    .where(sql`${table.idempotency_key} IS NOT NULL`),
}));

export const emergencyTransitionOutbox = pgTable(
  'emergency_transition_outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    emergency_id: uuid('emergency_id').notNull(),
    transition: varchar('transition', { length: 16 }).notNull(),
    transition_version: integer('transition_version').notNull(),
    selector: jsonb('selector')
      .$type<{ target_all: boolean; screen_ids: string[]; screen_group_ids: string[] }>()
      .notNull(),
    actor_id: uuid('actor_id'),
    status: varchar('status', { length: 16 }).notNull().default('PENDING'),
    attempts: integer('attempts').notNull().default(0),
    max_attempts: integer('max_attempts').notNull().default(20),
    available_at: timestamp('available_at').notNull().defaultNow(),
    claimed_at: timestamp('claimed_at'),
    completed_at: timestamp('completed_at'),
    last_error: text('last_error'),
    created_at: timestamp('created_at').notNull().defaultNow(),
    updated_at: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    transitionIdx: uniqueIndex('emergency_transition_outbox_transition_idx').on(
      table.emergency_id,
      table.transition_version
    ),
    pendingIdx: index('emergency_transition_outbox_pending_idx').on(
      table.status,
      table.available_at,
      table.created_at
    ),
  })
);

// Durable completion replay never reactivates or consumes an OTP again.
export const devicePairingCompletions = pgTable('device_pairing_completions', {
 device_id:uuid('device_id').notNull(),completion_request_id:uuid('completion_request_id').notNull(),
 pairing_id:uuid('pairing_id').notNull().unique(),csr_public_key_sha256:text('csr_public_key_sha256').notNull(),
 credential_sha256:text('credential_sha256').notNull(),certificate_serial:text('certificate_serial').notNull(),
 ca_certificate:text('ca_certificate').notNull(),created_at:timestamp('created_at').notNull().default(sql`(now() AT TIME ZONE 'UTC')`),
},table=>({pk:primaryKey({columns:[table.device_id,table.completion_request_id]})}));
