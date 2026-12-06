-- Sponsors bought under the old two-slot catalogue stored the tier itself as
-- `slot` ('featured' or 'standard'). The 12-slot catalogue needs a concrete
-- id. Move each legacy row into the first free slot of its tier; rows with no
-- free slot left are expired so the unique live-slot index cannot be broken.

UPDATE sponsors
   SET slot = (
         SELECT candidate.id
           FROM (
             SELECT 'featured-1' AS id UNION ALL SELECT 'featured-2'
             UNION ALL SELECT 'featured-3' UNION ALL SELECT 'featured-4'
             UNION ALL SELECT 'featured-5' UNION ALL SELECT 'featured-6'
           ) candidate
          WHERE NOT EXISTS (
            SELECT 1 FROM sponsors other
             WHERE other.slot = candidate.id
               AND other.id <> sponsors.id
               AND other.status IN ('active', 'cancelled')
               AND other.ends_at > CAST(strftime('%s', 'now') AS INTEGER) * 1000
          )
          ORDER BY candidate.id
          LIMIT 1
       )
 WHERE slot = 'featured'
   AND EXISTS (
     SELECT 1
       FROM (
         SELECT 'featured-1' AS id UNION ALL SELECT 'featured-2'
         UNION ALL SELECT 'featured-3' UNION ALL SELECT 'featured-4'
         UNION ALL SELECT 'featured-5' UNION ALL SELECT 'featured-6'
       ) candidate
      WHERE NOT EXISTS (
        SELECT 1 FROM sponsors other
         WHERE other.slot = candidate.id
           AND other.id <> sponsors.id
           AND other.status IN ('active', 'cancelled')
           AND other.ends_at > CAST(strftime('%s', 'now') AS INTEGER) * 1000
      )
   );

UPDATE sponsors
   SET slot = (
         SELECT candidate.id
           FROM (
             SELECT 'standard-1' AS id UNION ALL SELECT 'standard-2'
             UNION ALL SELECT 'standard-3' UNION ALL SELECT 'standard-4'
             UNION ALL SELECT 'standard-5' UNION ALL SELECT 'standard-6'
           ) candidate
          WHERE NOT EXISTS (
            SELECT 1 FROM sponsors other
             WHERE other.slot = candidate.id
               AND other.id <> sponsors.id
               AND other.status IN ('active', 'cancelled')
               AND other.ends_at > CAST(strftime('%s', 'now') AS INTEGER) * 1000
          )
          ORDER BY candidate.id
          LIMIT 1
       )
 WHERE slot = 'standard'
   AND EXISTS (
     SELECT 1
       FROM (
         SELECT 'standard-1' AS id UNION ALL SELECT 'standard-2'
         UNION ALL SELECT 'standard-3' UNION ALL SELECT 'standard-4'
         UNION ALL SELECT 'standard-5' UNION ALL SELECT 'standard-6'
       ) candidate
      WHERE NOT EXISTS (
        SELECT 1 FROM sponsors other
         WHERE other.slot = candidate.id
           AND other.id <> sponsors.id
           AND other.status IN ('active', 'cancelled')
           AND other.ends_at > CAST(strftime('%s', 'now') AS INTEGER) * 1000
      )
   );

UPDATE sponsors SET status = 'expired' WHERE slot IN ('featured', 'standard');
