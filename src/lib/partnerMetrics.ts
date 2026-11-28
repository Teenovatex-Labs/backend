import { prisma } from '../db.js';
import { getSetting } from './settings.js';

type MonthCount = { month: string; count: bigint };
type CountryCount = { country: string; count: bigint };

const asCounts = (rows: MonthCount[]): Map<string, number> =>
  new Map(
    rows.map(({ month, count }) => {
      const value = Number(count);
      if (!Number.isSafeInteger(value)) throw new Error('Partner metric count exceeds safe integer range');
      return [month, value];
    })
  );

const sum = (rows: number[]): number => rows.reduce((total, count) => total + count, 0);

export const getPartnerMetrics = async (now = new Date()) => {
  const firstMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
  const months = Array.from({ length: 12 }, (_, index) =>
    new Date(Date.UTC(firstMonth.getUTCFullYear(), firstMonth.getUTCMonth() + index, 1)).toISOString().slice(0, 7)
  );
  const [threshold, memberRows, labRows, lessonRows, eventRows, classRows, countryRows] = await Promise.all([
    getSetting('partner_min_cohort_size'),
    prisma.$queryRaw<MonthCount[]>`
      SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, COUNT(*) AS count
      FROM users
      WHERE role = 'member' AND created_at >= ${firstMonth} AND created_at <= ${now}
      GROUP BY 1
    `,
    prisma.$queryRaw<MonthCount[]>`
      SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, COUNT(*) AS count
      FROM projects
      WHERE hidden = false AND created_at >= ${firstMonth} AND created_at <= ${now}
      GROUP BY 1
    `,
    prisma.$queryRaw<MonthCount[]>`
      SELECT to_char(date_trunc('month', lp.completed_at), 'YYYY-MM') AS month, COUNT(*) AS count
      FROM lesson_progress lp
      JOIN users u ON u.id = lp.user_id
      WHERE u.role = 'member' AND lp.completed_at >= ${firstMonth} AND lp.completed_at <= ${now}
      GROUP BY 1
    `,
    prisma.$queryRaw<MonthCount[]>`
      SELECT to_char(date_trunc('month', starts_at), 'YYYY-MM') AS month, COUNT(*) AS count
      FROM events
      WHERE starts_at >= ${firstMonth} AND starts_at <= ${now}
      GROUP BY 1
    `,
    prisma.$queryRaw<MonthCount[]>`
      SELECT to_char(date_trunc('month', starts_at), 'YYYY-MM') AS month, COUNT(DISTINCT class_id) AS count
      FROM class_sessions
      WHERE starts_at >= ${firstMonth} AND starts_at <= ${now}
      GROUP BY 1
    `,
    prisma.$queryRaw<CountryCount[]>`
      SELECT initcap(btrim(a.country)) AS country, COUNT(DISTINCT i.used_by) AS count
      FROM invitations i
      JOIN applications a ON a.id = i.application_id
      JOIN application_windows w ON w.id = a.window_id
      JOIN users u ON u.id = i.used_by
      WHERE i.role = 'member'
        AND i.used_by IS NOT NULL
        AND a.status = 'accepted'
        AND w.is_test = false
        AND u.role = 'member'
        AND u.membership_status = 'active'
        AND btrim(a.country) <> ''
      GROUP BY initcap(btrim(a.country))
      ORDER BY initcap(btrim(a.country))
    `,
  ]);
  const byMetric = [
    asCounts(memberRows),
    asCounts(labRows),
    asCounts(lessonRows),
    asCounts(eventRows),
    asCounts(classRows),
  ];
  const monthly = months.map((month) => ({
    month,
    members_joined: byMetric[0]!.get(month) ?? 0,
    labs_created: byMetric[1]!.get(month) ?? 0,
    lessons_completed: byMetric[2]!.get(month) ?? 0,
    events_held: byMetric[3]!.get(month) ?? 0,
    classes_run: byMetric[4]!.get(month) ?? 0,
  }));
  const countries = countryRows.map(({ country, count }) => {
    const memberCount = Number(count);
    if (!Number.isSafeInteger(memberCount)) throw new Error('Partner country count exceeds safe integer range');
    const suppressed = memberCount < threshold;
    return { country, member_count: suppressed ? null : memberCount, suppressed };
  });
  return {
    period: { from_month: months[0]!, to_month: months[months.length - 1]! },
    suppression_threshold: threshold,
    totals: {
      members_joined: sum(monthly.map((row) => row.members_joined)),
      labs_created: sum(monthly.map((row) => row.labs_created)),
      lessons_completed: sum(monthly.map((row) => row.lessons_completed)),
      events_held: sum(monthly.map((row) => row.events_held)),
      classes_run: sum(monthly.map((row) => row.classes_run)),
    },
    monthly,
    countries,
  };
};
