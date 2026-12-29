import type pg from 'pg';

export const statisticsPeriods = [
  { id: 'all', label: 'All time', fromDays: null, toDays: null },
  { id: '30', label: 'Last 30 days', fromDays: 30, toDays: null },
  { id: 'previous-30', label: 'Previous 30 days', fromDays: 60, toDays: 30 },
  { id: '90', label: 'Last 90 days', fromDays: 90, toDays: null },
] as const;

export type StatisticsPeriod = typeof statisticsPeriods[number];

type CardStatistics = {
  id: string;
  drafted: number;
  banned: number;
  choices: number;
  picked: number;
  activations: number;
  wins: number;
  losses: number;
  draws: number;
};

export type PowerStatistics = {
  games: number;
  offers: number;
  choices: number;
  cards: CardStatistics[];
  pairs: { first: string; second: string; firstPicks: number; secondPicks: number }[];
};

export async function readPowerStatistics(pool: pg.Pool, period: StatisticsPeriod): Promise<PowerStatistics> {
  // A pick names the pair it came from. Before hands existed, a card was played as it was picked, so those
  // activations count as picks too: newer ones carry their options and older ones pair with the seat's preceding offer.
  // A later play from a hand follows a pick, never an offer, so it is only counted as an activation.
  type SummaryKey = 'games' | 'offers' | 'choices';
  const { rows: [row] } = await pool.query<Omit<PowerStatistics, SummaryKey> & Record<SummaryKey, string>>(`
    WITH finished AS (
      SELECT id, snapshot->'draft' AS draft, result->>'winner' AS winner
      FROM games
      WHERE status = 'finished'
        AND ($1::integer IS NULL OR finished_at >= now() - $1 * interval '24 hours')
        AND ($2::integer IS NULL OR finished_at < now() - $2 * interval '24 hours')
    ), records AS (
      SELECT e.game_id, e.seq, e.side, e.type, e.payload, g.winner
      FROM finished g JOIN game_events e ON e.game_id = g.id
      WHERE e.type IN ('ban', 'offer', 'pick', 'power')
    ), choices_and_uses AS (
      SELECT *, lag(type) OVER seat AS previous_type, lag(payload->'powers') OVER seat AS previous_offer
      FROM records WHERE type IN ('offer', 'pick', 'power')
      WINDOW seat AS (PARTITION BY game_id, side ORDER BY seq)
    ), picks AS (
      SELECT payload->>'power' AS id,
             COALESCE(payload->'offered', CASE WHEN type = 'power' AND previous_type = 'offer' THEN previous_offer END) AS options
      FROM choices_and_uses WHERE type IN ('pick', 'power')
    ), uses AS (
      SELECT game_id, side, winner, payload->>'power' AS id
      FROM choices_and_uses WHERE type = 'power'
    ), resolved AS (
      SELECT id, least(options->>0, options->>1) AS first, greatest(options->>0, options->>1) AS second
      FROM picks
      WHERE options->>0 <> options->>1 AND id IN (options->>0, options->>1) AND options->>2 IS NULL
    ), seat_uses AS (
      SELECT game_id, side, winner, id, count(*) AS activations
      FROM uses GROUP BY game_id, side, winner, id
    ), card_facts AS (
      SELECT c.id, 'draft' AS kind, 1 AS n FROM finished g CROSS JOIN LATERAL jsonb_array_elements_text(g.draft) c(id)
      UNION ALL SELECT payload->>'power', 'ban', 1 FROM records WHERE type = 'ban'
      UNION ALL SELECT first, 'choice', 1 FROM resolved
      UNION ALL SELECT second, 'choice', 1 FROM resolved
      UNION ALL SELECT id, 'pick', 1 FROM resolved
      UNION ALL SELECT id, 'activation', activations FROM seat_uses
      UNION ALL SELECT id, CASE WHEN winner IS NULL THEN 'draw' WHEN winner = side THEN 'win' ELSE 'loss' END, 1 FROM seat_uses
    ), cards AS (
      SELECT id, count(*) FILTER (WHERE kind = 'draft') AS drafted, count(*) FILTER (WHERE kind = 'ban') AS banned,
             count(*) FILTER (WHERE kind = 'choice') AS choices, count(*) FILTER (WHERE kind = 'pick') AS picked,
             coalesce(sum(n) FILTER (WHERE kind = 'activation'), 0) AS activations,
             count(*) FILTER (WHERE kind = 'win') AS wins, count(*) FILTER (WHERE kind = 'loss') AS losses,
             count(*) FILTER (WHERE kind = 'draw') AS draws
      FROM card_facts GROUP BY id
    ), pairs AS (
      SELECT first, second, count(*) FILTER (WHERE id = first) AS "firstPicks",
             count(*) FILTER (WHERE id = second) AS "secondPicks"
      FROM resolved GROUP BY first, second
    )
    SELECT (SELECT count(*) FROM finished)::text AS games,
           (SELECT count(*) FROM records WHERE type = 'offer')::text AS offers,
           (SELECT count(*) FROM resolved)::text AS choices,
           coalesce((SELECT jsonb_agg(to_jsonb(cards)) FROM cards), '[]'::jsonb) AS cards,
           coalesce((SELECT jsonb_agg(to_jsonb(pairs)) FROM pairs), '[]'::jsonb) AS pairs
  `, [period.fromDays, period.toDays]);
  return { ...row, games: Number(row.games), offers: Number(row.offers), choices: Number(row.choices) };
}
