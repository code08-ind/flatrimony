/**
 * Planned move-outs (FR-PASS-02; docs/05 §8.16): a member who gave a later day keeps the home until
 * that day is over (IST). Then this moves them out, exactly as leaving on the day does
 * (`private.leave_stay`, migration 0067): the review round, chores, notifications and, with fewer
 * than two left, the end of the stay. Safe to repeat.
 */
import { REVIEW_LIMITS } from '@flatrimony/shared';
import { sql } from 'kysely';
import type { Task } from '../runner.js';

export function plannedMoveOuts(batch = 200): Task {
  return {
    name: 'stays.move-out',
    async run({ db }) {
      const { rows } = await sql<{ n: number }>`
        select private.apply_due_leaves((now() at time zone 'Asia/Kolkata')::date,
                                        ${REVIEW_LIMITS.revealDays}::int, ${batch}::int) as n`.execute(
        db,
      );
      return { movedOut: rows[0]?.n ?? 0 };
    },
  };
}
