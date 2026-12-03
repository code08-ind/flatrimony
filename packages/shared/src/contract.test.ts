/** Contract tests: shared enums and the SQL migrations must never drift (docs/00 "contracts first"). */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LIMITS } from './constants.js';
import { ENUMS } from './enums.js';

const migrationsDir = join(import.meta.dirname, '../../../supabase/migrations');
const sql = readdirSync(migrationsDir)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(join(migrationsDir, f), 'utf8'))
  .join('\n');

function sqlEnums(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const re = /create type public\.(\w+)\s+as enum\s*\(([^)]*)\)/gi;
  for (const m of sql.matchAll(re)) {
    out[m[1]!] = [...m[2]!.matchAll(/'([^']+)'/g)].map((v) => v[1]!);
  }
  // `alter type ... add value 'x'` in later migrations
  for (const m of sql.matchAll(
    /alter type public\.(\w+)\s+add value(?: if not exists)?\s+'([^']+)'/gi,
  )) {
    (out[m[1]!] ??= []).push(m[2]!);
  }
  return out;
}

describe('enum contract with supabase/migrations', () => {
  const fromSql = sqlEnums();

  it('every SQL enum exists in packages/shared with the same values in the same order', () => {
    expect(Object.keys(fromSql).length).toBeGreaterThan(40);
    for (const [name, values] of Object.entries(fromSql)) {
      expect(ENUMS[name as keyof typeof ENUMS], `enum ${name} missing in shared`).toEqual(values);
    }
  });

  it('packages/shared declares no enum that SQL does not have', () => {
    expect(Object.keys(ENUMS).sort()).toEqual(Object.keys(fromSql).sort());
  });
});

/** The `create table <name> ( ... );` block, whitespace-normalised. */
// Plain string search (no RegExp built from input): the `create table` statement ends at the first
// line that is exactly ");".
const lowerSql = sql.toLowerCase();
function tableBlock(name: string): string {
  const start = lowerSql.indexOf(`create table ${name.toLowerCase()} (`);
  if (start === -1) throw new Error(`table ${name} not found in migrations`);
  const end = lowerSql.indexOf('\n);', start);
  return sql.slice(start, end).replace(/\s+/g, ' ');
}
const norm = (s: string) => s.replace(/\s+/g, ' ');
const statements = () => lowerSql.split(';').map((stmt) => stmt.replace(/\s+/g, ' ').trim());

describe('limits contract with supabase/migrations', () => {
  // [table, expected fragment of its own CREATE TABLE block, whitespace-insensitive]
  const expectations: [string, string][] = [
    ['public.profiles', `char_length(display_name) between 1 and ${LIMITS.displayNameMaxChars}`],
    ['public.profiles', `char_length(bio) <= ${LIMITS.bioMaxChars}`],
    ['public.profiles', `cardinality(languages) <= ${LIMITS.languagesMax}`],
    ['public.profiles', `(current_date - interval '${LIMITS.minAge} years')`],
    ['public.profiles', `char_length(college_name) between 1 and ${LIMITS.collegeNameMaxChars}`],
    ['public.preferences', `budget_min_inr >= ${LIMITS.budgetInr.min}`],
    ['public.preferences', `budget_max_inr <= ${LIMITS.budgetInr.max}`],
    [
      'public.preferences',
      `lease_months between ${LIMITS.leaseMonths.min} and ${LIMITS.leaseMonths.max}`,
    ],
    ['public.preferences', `lease_months smallint not null default ${LIMITS.leaseMonths.default}`],
    ['public.anchors', `char_length(label) between 1 and ${LIMITS.anchorLabelMaxChars}`],
    [
      'public.anchors',
      `max_commute_min between ${LIMITS.commuteMinutes.min} and ${LIMITS.commuteMinutes.max}`,
    ],
    [
      'public.anchors',
      `max_commute_min smallint not null default ${LIMITS.commuteMinutes.default}`,
    ],
    [
      'public.commute_zones',
      `max_minutes between ${LIMITS.commuteMinutes.min} and ${LIMITS.commuteMinutes.max}`,
    ],
    ['public.profile_photos', `position between 0 and ${LIMITS.profilePhotos.max - 1}`],
  ];

  it.each(expectations)('%s enforces: %s', (table, fragment) => {
    expect(tableBlock(table)).toContain(norm(fragment));
  });

  it('preferred areas are capped by the max-rows trigger', () => {
    expect(norm(sql)).toContain(
      `on public.preference_areas for each row execute function public.enforce_max_rows('${LIMITS.preferredAreasMax}'`,
    );
  });

  // Constraint changes made on purpose after the CREATE TABLE, each re-checked against LIMITS.
  // 0008: 18+ is counted on the date in India instead of UTC (code review T2.5).
  const knownAlterations: [string, string][] = [
    ['add constraint profiles_adult_chk', `::date - interval '${LIMITS.minAge} years'`],
    // 0030: a review hold (T6.4) keeps the account paused; no limit of the contract changes.
    ['add constraint profiles_review_hold_chk', 'review_hold_at is null or is_paused'],
  ];

  it('no later migration alters these constraints behind the contract', () => {
    for (const table of new Set(expectations.map(([t]) => t))) {
      const alters = statements().filter(
        (stmt) =>
          stmt.includes(`alter table ${table} `) &&
          stmt.includes('constraint') &&
          !knownAlterations.some(([marker]) => stmt.includes(marker)) &&
          !stmt.includes('drop constraint profiles_adult_chk'),
      );
      expect(alters, `${table} has an ALTER ... CONSTRAINT; update this contract test`).toEqual([]);
    }
  });

  it.each(knownAlterations)('the redefined %s still enforces %s', (marker, fragment) => {
    const stmt = statements().find((s) => s.includes(marker));
    expect(stmt, `${marker} not found`).toBeDefined();
    expect(stmt).toContain(norm(fragment));
  });
});
