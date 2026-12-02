/**
 * ZIP inspection for archives too large to hold in memory.
 *
 * The API-side guard (`src/telegram/content-guard.ts`) reads a whole ZIP into
 * a Buffer because the Bot API only serves files up to 20 MB. The MTProto
 * worker downloads files up to ~2 GB, and some of those are 2.6 GB, so it
 * streams the central directory with `yauzl` instead.
 *
 * The rules are the same: names are checked for foreign t.me links, and only
 * small text/PDF entries are inflated, capped by the same byte budget. Course
 * material is never read into memory or removed.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import yauzl from 'yauzl';
import {
  ArchiveManifest,
  ArchiveManifestEntry,
  GuardFinding,
  GuardOptions,
  GuardReport,
  MANIFEST_MAX_ENTRIES,
  allowedSet,
  iconSiblings,
  inspectEntryName,
  inspectPdfEntry,
  inspectTextEntry,
  inspectKind,
  makeManifestEntry,
  makeReport,
} from '../../src/telegram/content-guard';

const execFileAsync = promisify(execFile);

const CORRUPT: GuardFinding = {
  kind: 'promo',
  entry: '(archive)',
  detail: 'archive could not be opened (corrupt or encrypted)',
};

/** Names in a ZIP without inflating anything. */
export function listZipNames(path: string, limit = 4000): Promise<string[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) {
        reject(err ?? new Error('archive could not be opened'));
        return;
      }
      const names: string[] = [];
      zip.on('error', reject);
      zip.on('end', () => resolve(names));
      zip.on('entry', (entry) => {
        names.push(entry.fileName);
        if (names.length >= limit) {
          zip.close();
          resolve(names);
          return;
        }
        zip.readEntry();
      });
      zip.readEntry();
    });
  });
}

/**
 * Stream a ZIP on disk and return the same report shape as `analyzeContent`.
 * Only entries below `maxEntryBytes` are inflated; everything else contributes
 * its name and nothing more.
 */
export function scanZipPath(path: string, opts: GuardOptions = {}): Promise<GuardReport> {
  const allowed = allowedSet(opts);
  const maxEntries = opts.maxEntries ?? 4000;
  const maxEntryBytes = opts.maxEntryBytes ?? 2 * 1024 * 1024;
  const maxTotalBytes = opts.maxTotalBytes ?? 48 * 1024 * 1024;

  return new Promise((resolve) => {
    let done = false;
    const finish = (report: GuardReport) => {
      if (done) return;
      done = true;
      resolve(report);
    };

    yauzl.open(path, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) {
        finish(makeReport([CORRUPT], [], 0));
        return;
      }

      const findings: GuardFinding[] = [];
      const removable: string[] = [];
      const names: string[] = [];
      let inspected = 0;
      let inflated = 0;
      let encrypted = 0;

      // The streamed scanner still owes the catalog a "what's inside" preview.
      // Building it from the central directory costs nothing extra: yauzl has
      // already read every entry header by the time it fires `entry`.
      const manifestEntries: ArchiveManifestEntry[] = [];
      const manifestKinds = new Map<string, { label: string; count: number; bytes: number }>();
      let manifestCount = 0;
      let manifestBytes = 0;
      const addToManifest = (name: string, size: number) => {
        manifestCount++;
        manifestBytes += size;
        const row = makeManifestEntry(name, size);
        if (manifestEntries.length < MANIFEST_MAX_ENTRIES) manifestEntries.push(row);
        const bucket = manifestKinds.get(row.kind) ?? {
          label: row.kind,
          count: 0,
          bytes: 0,
        };
        bucket.count++;
        bucket.bytes += size;
        manifestKinds.set(row.kind, bucket);
      };
      const manifest = (): ArchiveManifest => ({
        entryCount: manifestCount,
        totalBytes: manifestBytes,
        truncated: manifestCount > manifestEntries.length,
        entries: manifestEntries,
        kinds: [...manifestKinds.values()].sort(
          (a, b) => b.count - a.count || b.bytes - a.bytes,
        ),
      });

      zip.on('error', () => finish(makeReport([CORRUPT], removable, inspected, manifest())));
      zip.on('end', () => {
        if (encrypted > 0) {
          findings.push({
            kind: 'promo',
            entry: '(archive)',
            detail: `${encrypted} encrypted entr${encrypted === 1 ? 'y' : 'ies'} could not be inspected`,
          });
        }
        removable.push(...iconSiblings(removable, names));
        finish(makeReport(findings, removable, inspected, manifest()));
      });
      zip.on('entry', (entry) => {
        if (entry.fileName.endsWith('/')) {
          zip.readEntry();
          return;
        }
        if (names.length < maxEntries) names.push(entry.fileName);
        addToManifest(entry.fileName, entry.uncompressedSize ?? 0);
        if (inspected >= maxEntries || inflated >= maxTotalBytes) {
          // Stop reading inside entries but keep walking the directory so the
          // manifest still describes the whole pack.
          zip.readEntry();
          return;
        }
        inspected++;

        findings.push(...inspectEntryName(entry.fileName, allowed));

        const kind = inspectKind(entry.fileName);
        if (kind !== 'text' && kind !== 'pdf') {
          zip.readEntry();
          return;
        }
        if (entry.isEncrypted()) {
          encrypted++;
          zip.readEntry();
          return;
        }
        if (entry.uncompressedSize > maxEntryBytes) {
          zip.readEntry();
          return;
        }

        zip.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) {
            zip.readEntry();
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          stream.on('data', (chunk: Buffer) => {
            if (size >= maxEntryBytes) return;
            const room = maxEntryBytes - size;
            const slice = chunk.length > room ? chunk.subarray(0, room) : chunk;
            chunks.push(slice);
            size += slice.length;
          });
          stream.on('error', () => zip.readEntry());
          stream.on('end', () => {
            const data = Buffer.concat(chunks);
            inflated += data.length;
            if (kind === 'pdf') {
              findings.push(...inspectPdfEntry(entry.fileName, data, allowed));
            } else {
              findings.push(
                ...inspectTextEntry(entry.fileName, data.toString('utf8'), allowed, removable),
              );
            }
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

/**
 * Remove the flagged entries in place with the system `zip` binary, which
 * streams and never loads the archive into Node's heap. Returns false when
 * the file could not be rewritten, so the caller can leave it flagged.
 */
export async function stripZipPath(path: string, removable: string[]): Promise<boolean> {
  if (!removable.length) return false;
  // A name starting with "-" would be parsed as a flag by Info-ZIP. Those are
  // vanishingly rare; leave the archive flagged rather than guess.
  const names = removable.filter((name) => name && !name.startsWith('-'));
  if (!names.length) return false;

  try {
    // `-nw` keeps `[CourseClub.Me].url` and friends literal: without it
    // Info-ZIP treats `[...]` as a character class and silently deletes
    // nothing, which left those packs flagged forever.
    await execFileAsync('zip', ['-q', '-nw', '-d', path, ...names], {
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (err) {
    console.warn(`zip -d failed: ${(err as Error).message.slice(0, 200)}`);
    return false;
  }

  // `zip -d` exits 0 even when a name did not match, so verify the ad entries
  // are actually gone before claiming the copy is cleaned.
  try {
    const left = new Set(await listZipNames(path));
    return names.every((name) => !left.has(name));
  } catch {
    return false;
  }
}
