// Links every song that has no ForScoreLink yet to its score in a forScore
// set-list export, by title (and composer/artist when titles repeat).
// ADDITIVE only: never changes or deletes an existing link. Dry run by
// default; pass --apply to write. Connects with DIRECT_URL, like add-songs.ts.
//
//   python3 scripts/forscore-export-to-json.py ~/Downloads/Footdrums.4ss > scripts/forscore-export.json
//   npx tsx scripts/link-forscore.ts            # shows what it would link / can't match
//   npx tsx scripts/link-forscore.ts --apply
//
// Run it after adding songs to a database (or re-exporting the set list).
import { PrismaClient } from "../src/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { readFileSync } from "node:fs";

type Score = { title: string; composer: string; filename: string | null };
const apply = process.argv.includes("--apply");
const file = process.argv.find((a) => a.endsWith(".json")) ?? "scripts/forscore-export.json";
const scores: Score[] = JSON.parse(readFileSync(file, "utf8"));

// Same spirit as forScore's own matching: case/diacritics/punctuation-blind.
export const norm = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim();
// "Unwritten in F" / "… in Bb" are key variants of a chart, not other songs.
const stripKey = (s: string) => s.replace(/\s+in\s+[A-G][#b]?m?$/i, "");

export function findScore(song: string, artist: string): Score | "ambiguous" | null {
  const want = norm(song);
  for (const pass of [(t: string) => norm(t), (t: string) => norm(stripKey(t))]) {
    const hits = scores.filter((s) => pass(s.title) === want);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      const a = norm(artist);
      const byArtist = hits.filter((s) => s.composer && (norm(s.composer).includes(a) || a.includes(norm(s.composer))));
      return byArtist.length === 1 ? byArtist[0] : "ambiguous";
    }
  }
  return null;
}

async function main() {
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!url) {
    console.error("No database address: set DIRECT_URL (or DATABASE_URL) first, e.g.\n  set -a && source .env.supabase && set +a");
    process.exit(1);
  }
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  console.log(apply ? "APPLYING changes" : "DRY RUN (nothing written) — add --apply to write");
  const dbs = await prisma.songDatabase.findMany({ select: { performerId: true, songs: { select: { name: true, artist: true } } } });
  const links = await prisma.forScoreLink.findMany({ select: { performerId: true, songName: true, artistName: true, title: true } });
  const have = new Set(links.map((l) => `${l.performerId}|${l.songName}|${l.artistName}`));
  const seen = new Set<string>(), toAdd: { performerId: string; songName: string; artistName: string; title: string; filename: null }[] = [], unmatched: string[] = [];
  const used = new Set<string>(links.map((l) => l.title ?? ""));
  for (const db of dbs) for (const s of db.songs) {
    const key = `${db.performerId}|${s.name}|${s.artist}`;
    if (seen.has(key)) continue; seen.add(key);
    if (have.has(key)) continue;
    const m = findScore(s.name, s.artist);
    if (m && m !== "ambiguous") { toAdd.push({ performerId: db.performerId, songName: s.name, artistName: s.artist, title: m.title, filename: null }); used.add(m.title); console.log(`   + ${s.name} — ${s.artist}  →  "${m.title}"`); }
    else unmatched.push(`${s.name} — ${s.artist}${m ? " (several scores match)" : ""}`);
  }
  console.log(`\n${toAdd.length} to link, ${unmatched.length} songs with no score in the export:`);
  unmatched.forEach((u) => console.log("   ? " + u));
  console.log(`\nScores in the export that no song in your databases uses (add the song, or ignore):`);
  scores.filter((s) => !used.has(s.title)).forEach((s) => console.log(`   · ${s.title}`));
  if (apply && toAdd.length) await prisma.forScoreLink.createMany({ data: toAdd, skipDuplicates: true });
  await prisma.$disconnect();
}
if (process.argv[1]?.endsWith("link-forscore.ts")) main();
