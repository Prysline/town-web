import type { DatabaseSync } from 'node:sqlite';

export function migrateFacilities(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE players ADD COLUMN last_meal_at INTEGER;
    ALTER TABLE players ADD COLUMN next_training_at INTEGER;
    ALTER TABLE players ADD COLUMN school_day TEXT;
    CREATE TABLE dining_menu (
      world TEXT NOT NULL REFERENCES worlds(id), day TEXT NOT NULL, position INTEGER NOT NULL,
      no INTEGER NOT NULL, quantity INTEGER NOT NULL CHECK (quantity >= 0),
      PRIMARY KEY (world, day, no)
    ) STRICT;
    CREATE TABLE player_activities (
      player INTEGER NOT NULL REFERENCES players(id), request TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('dining','gym','school')), choice INTEGER NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY (player, request)
    ) STRICT;
    PRAGMA user_version = 7;
  `);
}

// Jobs use the source job numbers. Day labour was the only job before this version.
export function migrateJobs(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE players ADD COLUMN job_no INTEGER;
    ALTER TABLE players ADD COLUMN mastered_no INTEGER;
    UPDATE players SET job_no = CASE job_id WHEN 'day-labor' THEN 1 END,
      mastered_no = CASE mastered_job WHEN 'day-labor' THEN 1 END;
    ALTER TABLE players DROP COLUMN job_id;
    ALTER TABLE players DROP COLUMN mastered_job;
    PRAGMA user_version = 9;
  `);
}

export function migrateBank(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE players ADD COLUMN term_deposit INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE players ADD COLUMN loan_daily INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE players ADD COLUMN loan_left INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE players ADD COLUMN settled_day TEXT;
    CREATE TABLE bank_entries (
      id INTEGER PRIMARY KEY, player INTEGER NOT NULL REFERENCES players(id), at INTEGER NOT NULL,
      account TEXT NOT NULL CHECK (account IN ('ordinary','term')), kind TEXT NOT NULL, party TEXT,
      delta INTEGER NOT NULL, balance INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX bank_entries_player ON bank_entries (player, id);
    CREATE TABLE bank_requests (
      player INTEGER NOT NULL REFERENCES players(id), request TEXT NOT NULL, signature TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY (player, request)
    ) STRICT;
    PRAGMA user_version = 10;
  `);
}

export function migrateHealth(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE players ADD COLUMN condition TEXT NOT NULL DEFAULT 'normal'
      CHECK (condition IN ('best','good','normal','poor','bad','worst'));
    ALTER TABLE players ADD COLUMN illness TEXT
      CHECK (illness IN ('mild-cold','cold','pneumonia','tuberculosis','tumour','cancer'));
    -- Below zero the character is ill. New characters start at 50 in the source.
    ALTER TABLE players ADD COLUMN illness_points INTEGER NOT NULL DEFAULT 50;
    CREATE TABLE player_treatments (
      player INTEGER NOT NULL REFERENCES players(id), request TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY (player, request)
    ) STRICT;
    PRAGMA user_version = 11;
  `);
}
