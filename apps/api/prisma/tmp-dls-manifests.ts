/**
 * Build the "What's inside" manifest for the five Deep Learning Specialization
 * ZIPs from the local copies (temporary one-off).
 *
 * Reads the ZIP central directory only — nothing is extracted. The shape is the
 * one `content-guard.ts` writes, so the locked preview looks like every other
 * course's.
 *
 *   npx tsx apps/api/prisma/tmp-dls-manifests.ts /tmp/opencode/dls
 */
import AdmZip from 'adm-zip';
import {
  MANIFEST_MAX_ENTRIES,
  manifestKindOf,
  makeManifestEntry,
  type ArchiveManifest,
} from '../src/telegram/content-guard';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2] ?? '/tmp/opencode/dls';

function build(file: string): ArchiveManifest {
  const zip = new AdmZip(file);
  const entries: ArchiveManifest['entries'] = [];
  const kinds = new Map<string, { label: string; count: number; bytes: number }>();
  let entryCount = 0;
  let totalBytes = 0;
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    entryCount++;
    const size = entry.header.size ?? 0;
    totalBytes += size;
    const label = manifestKindOf(entry.entryName);
    const bucket = kinds.get(label) ?? { label, count: 0, bytes: 0 };
    bucket.count++;
    bucket.bytes += size;
    kinds.set(label, bucket);
    if (entries.length < MANIFEST_MAX_ENTRIES) {
      entries.push(makeManifestEntry(entry.entryName, size));
    }
  }
  return {
    entryCount,
    totalBytes,
    truncated: entryCount > entries.length,
    entries,
    kinds: [...kinds.values()].sort((a, b) => b.count - a.count || b.bytes - a.bytes),
  };
}

const rows = readdirSync(dir)
  .filter((f) => f.toLowerCase().endsWith('.zip'))
  .sort()
  .map((fileName) => {
    const manifest = build(join(dir, fileName));
    console.log(fileName, manifest.entryCount, 'entries', Math.round(manifest.totalBytes / 2 ** 20), 'MiB');
    return { fileName, manifest };
  });

const out = join(dir, 'manifests.json');
writeFileSync(out, JSON.stringify(rows));
console.log('wrote', out, Math.round(JSON.stringify(rows).length / 1024), 'KB');
