// Copy the profiles saved on this machine (data/algometis.db or data/profiles.json) into the Supabase
// database. Run it once when you switch to STORAGE=supabase. Existing rows with the same id are
// overwritten by the local copy; nothing local is changed or deleted.
//
//   node scripts/db/migrate-to-supabase.mjs              uses DATA_DIR (default ./data) and .env
//   node scripts/db/migrate-to-supabase.mjs --dry-run    only counts what would be copied
import fs from 'node:fs'
import path from 'node:path'
import { config } from '../../server/config.js'
import { reviveProfile } from '../../server/memory/store.js'
import { loadSqlite } from '../../server/storage/sqlite.js'
import { openSupabase } from '../../server/storage/supabase.js'

export function readLocalProfiles(dataDir) {
  const dbFile = path.join(dataDir, 'algometis.db')
  const jsonFile = path.join(dataDir, 'profiles.json')
  const out = new Map()
  const mod = loadSqlite()
  if (mod?.DatabaseSync && fs.existsSync(dbFile)) {
    const db = new mod.DatabaseSync(dbFile, { readOnly: true })
    for (const row of db.prepare('SELECT id, data FROM profiles').iterate()) {
      try {
        const p = reviveProfile(row.id, JSON.parse(row.data))
        if (p) out.set(row.id, p)
      } catch {
        /* skip a malformed row */
      }
    }
    db.close()
    return { source: dbFile, profiles: out }
  }
  if (fs.existsSync(jsonFile)) {
    for (const [id, raw] of Object.entries(JSON.parse(fs.readFileSync(jsonFile, 'utf8')))) {
      const p = reviveProfile(id, raw)
      if (p) out.set(id, p)
    }
    return { source: jsonFile, profiles: out }
  }
  return { source: null, profiles: out }
}

export async function migrate({ dataDir, url, key, dryRun = false, fetchImpl, log = console.log }) {
  const { source, profiles } = readLocalProfiles(dataDir)
  if (!source) {
    log(`No local profiles found in ${dataDir} (looked for algometis.db and profiles.json).`)
    return { copied: 0 }
  }
  log(`Found ${profiles.size} profile(s) in ${source}.`)
  if (dryRun) return { copied: 0, found: profiles.size }
  const db = openSupabase({ url, key, fetchImpl })
  await db.check()
  await db.profileBackend.save([...profiles])
  log(`Copied ${profiles.size} profile(s) to ${db.url}.`)
  return { copied: profiles.size }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)
if (isMain) {
  migrate({ dataDir: config.dataDir, url: config.supabaseUrl, key: config.supabaseKey, dryRun: process.argv.includes('--dry-run') }).catch((e) => {
    console.error(`Migration failed: ${e.message}`)
    process.exit(1)
  })
}
