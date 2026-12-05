import { eq, and, desc, sql } from 'drizzle-orm';
import { getDatabase, schema, type DbExecutor } from '@/db';
import type { ActorContext } from '@/rbac/policy';
import { contentReadCondition, type ContentAbility, type ContentOwnerScope } from '@/rbac/content-ownership';
import { AppError } from '@/utils/app-error';
import { hasActiveOrUnconfirmedSnapshotReference } from '@/services/media-authority-references';
import { activeLiveOccurrenceReference } from '@/services/live-reference-guards';

export class PresentationRepository {
  async create(data: {
    name: string;
    description?: string;
    layout_id?: string;
    created_by: string;
    owner_scope?: ContentOwnerScope;
    owner_department_id?: string | null;
  }, executor?: DbExecutor) {
    const db = executor ?? getDatabase();
    const result = await db.insert(schema.presentations).values(data).returning();
    return result[0];
  }

  async findById(id: string, executor?: DbExecutor) {
    const db = executor ?? getDatabase();
    const result = await db
      .select()
      .from(schema.presentations)
      .where(eq(schema.presentations.id, id));
    return result[0] || null;
  }

  async list(options: {
    page?: number;
    limit?: number;
    created_by?: string;
    actor?: ActorContext;
    ability?: ContentAbility;
  }) {
    const db = getDatabase();
    const page = options.page || 1;
    const limit = options.limit || 20;
    const offset = (page - 1) * limit;

    const conditions = [];
    if (options.created_by) {
      conditions.push(eq(schema.presentations.created_by, options.created_by));
    }
    if (options.actor) {
      const accessCondition = contentReadCondition(options.actor, schema.presentations, options.ability, 'Presentation');
      if (accessCondition) conditions.push(accessCondition);
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    let query = db.select().from(schema.presentations);
    if (whereClause) {
      query = query.where(whereClause) as any;
    }

    const [totalRow] = await db
      .select({ count: sql<number>`count(*)` })
      .from(schema.presentations)
      .where(whereClause);

    const items = await query
      .orderBy(desc(schema.presentations.created_at))
      .limit(limit)
      .offset(offset);

    return {
      items,
      total: Number(totalRow?.count || 0),
      page,
      limit,
    };
  }

  async update(id: string, data: Partial<typeof schema.presentations.$inferInsert>, executor?: DbExecutor) {
    const db = executor ?? getDatabase();
    const result = await db
      .update(schema.presentations)
      .set({ ...data, updated_at: new Date() })
      .where(eq(schema.presentations.id, id))
      .returning();
    return result[0] || null;
  }

  async delete(id: string, executor?: DbExecutor) {
    const remove = async (db: DbExecutor) => {
      const [parent] = await db.select({ id: schema.presentations.id }).from(schema.presentations)
        .where(eq(schema.presentations.id, id)).for('update');
      if (!parent) return;
      // Read references AFTER the parent lock. Normal admissions hold SHARE;
      // migration0076 additionally fences SQL/older writers through parent FKs.
      const schedule = await db.select({ id: schema.scheduleItems.id }).from(schema.scheduleItems)
        .where(eq(schema.scheduleItems.presentation_id, id)).limit(1);
      const publication = await hasActiveOrUnconfirmedSnapshotReference(id, db);
      const preparation = await db.select({ id: schema.liveFallbackPreparations.id }).from(schema.liveFallbackPreparations)
        .where(and(eq(schema.liveFallbackPreparations.presentation_id, id), sql`${schema.liveFallbackPreparations.state} IN ('PENDING','PROCESSING')`)).limit(1);
      const live = await db.select({ id: schema.liveScheduleOccurrences.id }).from(schema.liveScheduleOccurrences)
        .innerJoin(schema.liveFallbackPreparations, eq(schema.liveFallbackPreparations.id, schema.liveScheduleOccurrences.preparation_id))
        .where(and(eq(schema.liveFallbackPreparations.presentation_id, id), sql`(${activeLiveOccurrenceReference()} OR EXISTS (
          SELECT 1 FROM ${schema.liveRuns} run WHERE run.occurrence_id=${schema.liveScheduleOccurrences.id} AND run.teardown_confirmed_at IS NULL
        ))`)).limit(1);
      if (schedule.length || publication || preparation.length || live.length) throw new AppError({
        statusCode: 409, code: 'PRESENTATION_IN_USE',
        message: 'Remove schedule references and complete active publication or Live teardown before deleting this presentation.',
        details: { blockers: { schedule_items: schedule.length, publications: Number(publication), pending_fallbacks: preparation.length, live_occurrences: live.length } },
      });
      await db.delete(schema.presentationItems).where(eq(schema.presentationItems.presentation_id, id));
      await db.delete(schema.presentationSlotItems).where(eq(schema.presentationSlotItems.presentation_id, id));
      await db.delete(schema.presentations).where(eq(schema.presentations.id, id));
    };
    if (executor) await remove(executor);
    else await getDatabase().transaction(remove);
  }
}

export function createPresentationRepository(): PresentationRepository {
  return new PresentationRepository();
}
