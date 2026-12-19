# SHA-256 integrity check for the BYO import manifest (design for issue 34)

Status: design only. No behaviour changes shipping with this document; implementation
follows once the open decisions at the end are agreed. This is the write-up issue 34
asks for: what is hashed, where the expected values come from without distributing
game data, and what it costs.

## 1. The gap today

`web/byo-manifest.js` verifies an install by byte size only. Its own header says so
(`web/byo-manifest.js:9`): `getFile()` is metadata, so about 22 entries resolve in
milliseconds on every boot. That catches the two failures OPFS actually produces
(eviction, truncation mid-write) and cannot catch a file of the right length with
the wrong contents. The Manage screen's opt-in deep check reads every byte of every
file but still only compares length (`web/byo-wizard-steps.js:638`), and it loads
each whole file into memory with `arrayBuffer()` to do it.

A same-size corrupted file therefore passes every check the product has. Hashing
closes exactly that hole and nothing else (see the threat model in section 3).

## 2. What is hashed

One digest per manifest entry, over the exact bytes stored in OPFS for that entry:

- every `.big` archive copied by `ingest()` (`web/byo-assets.js:97`), at its bare
  archive name;
- every loose file copied from `Data/Scripts`, `Data/Cursors` and `Data/WaterPlane`
  (`web/byo-assets.js:124`), at its `Data/...` path;
- every entry extracted by `ingestPackage()` from a `.gxpkg`
  (`web/byo-assets.js:210`), over exactly the tar entry bytes (not the 512-byte
  padding).

The hash covers the file bytes only. It does not cover the filename, the path, or
anything inside a `.big` archive: a byte-identical container has byte-identical
contents by construction, and keying the digest to the path would make the
`Music.big` shadowing rule (one stored file, two retail files of that name,
`web/byo-groups.js:29`) harder to reason about for no gain. The manifest entry
already keys the hash by `path`.

## 3. Threat model, stated plainly

A stored hash detects accidental damage: bit rot in OPFS, a wrong file copied into
an archive's slot, a same-length overwrite. It does not detect an attacker who can
write to OPFS, because that attacker can rewrite the manifest hash too. Only the
shipped reference table (section 6) resists that case, and only for the archives
it lists. Neither tier detects a source file that was already corrupt before
import (the import-time hash faithfully records the corrupt bytes); only the
reference tier can, by definition. Hashing at the engine read layer (per OPFS
read in the I/O worker) is out of scope: the engine reads archives repeatedly,
and a pre-boot or on-demand check is where the cost belongs.

## 4. Algorithm: chunked SHA-256 over WebCrypto

WebCrypto has no incremental hash API. `crypto.subtle.digest` hashes one whole
buffer in one call, so "hash while copying" (the issue's suggested shape) needs a
construction built from per-chunk digests, or a vendored incremental
implementation. The options measured in section 7:

| Option | Definition | Streaming memory | Measured rate (section 7) |
|---|---|---|---|
| One-shot `subtle.digest` per file | Plain SHA-256 of the file | Whole file as one `ArrayBuffer` (largest archive is 317.5 MiB, `docs/ASSET-SIZE.md`) | 686 MiB/s at 256 MiB |
| Chunked (recommended) | `SHA-256(concat(SHA-256(chunk_i)))` over fixed 4 MiB frames, raw digest bytes concatenated | One 4 MiB frame plus 32 bytes of digest per frame | 518 MiB/s |
| Vendored pure-JS incremental | Plain SHA-256, fed chunk by chunk | One frame | 34 MiB/s |

Recommendation: the chunked construction, labelled honestly as its own algorithm
rather than called plain SHA-256 of the file. Rationale:

- It is the only option that hashes during the copy in a single streaming pass
  with bounded memory, using only platform WebCrypto (no vendored crypto code to
  audit, licence-check, or keep in step with script load order).
- Its measured rate is far above the OPFS copy rate on the bench machine, so the
  hash hides under the copy (section 7). The pure-JS rate does not: it would
  dominate the import.
- The one-shot option is simpler and interoperable with `sha256sum`, and it stays
  the fallback if reviewers prefer a standard definition over streaming. Its cost
  is a whole-file buffer per archive and a second read of the source.

Frames must be fixed-size by re-chunking whatever the source stream delivers.
Measured finding from the bench: hashing the chunks exactly as `Blob.stream()`
handed them over produced a different root digest for the same bytes than hashing
the same bytes in exact 4 MiB slices, because stream chunk boundaries are the
browser's choice. Framing is therefore part of the algorithm definition:
4 MiB frames in file order, the last frame partial, an empty file has zero
frames (root is the digest of the empty concatenation).

Identity: top-level manifest field `hashAlgo: "gx-sha256-chunked-4m-v1"`, and per
entry `sha256c: "<64 lowercase hex chars>"`, present only when a hash was computed.
The algorithm tag in the name is deliberate: a reader that checks the value with
`sha256sum` must fail loudly instead of concluding the file is corrupt. For a
file of 4 MiB or less the chunked root is `SHA-256(SHA-256(content))`, which is
not the plain file digest.

Test vectors for the framing (computed independently of any browser code, with
Python `hashlib`):

| Input | Chunked root |
|---|---|
| empty | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `abc` | `4f8b42c22dd3729b519ba6f68d2da7cc5b2d606d05daed5ad5128cc03e6c6358` |
| 4 MiB of zero bytes | `c7e946d101855255d919ef0c70718633adf77d3dfb3adeeecf5d0cb4e951be58` |
| 4 MiB + 1 zero bytes | `14a4d47f23a30177885d9820122f17d2d3a55fe63f7f5c27b95f689e0b2accd6` |

(Plain SHA-256 of `abc` is `ba7816bf...00015ad`, included so nobody mistakes the
two constructions.)

## 5. Where the hash is computed, and where it is checked

Two verification tiers, keeping the boot check exactly as fast as it is today:

- **Boot (unchanged):** `verify()` stays size-only and metadata-only, so every
  boot still costs milliseconds. A hash check on every boot would read 1.1 to
  2.1 GB and defeat on-demand OPFS reads.
- **Deep check (Manage screen, opt-in):** the existing deep check is upgraded from
  length-only to streaming re-read plus hash compare. This also replaces its
  whole-file `arrayBuffer()` with the same bounded-memory streaming path, which
  is a memory improvement independent of hashing. Wording follows the rule the
  Manage screen already lives by (`web/byo-wizard-steps.js:662`): it may claim a
  hash match only against the baseline it actually compared with (section 6).

Computation points in the implementation, all through one shared helper so the
two import routes cannot drift:

1. `ingest()` and `ingestPackage()`: hash during the copy. `writeToOPFS`
   (`web/byo-assets.js:42`) currently writes a whole `Blob` in one call; the
   hashed variant streams the source `Blob`, re-chunks to 4 MiB frames, and for
   each frame awaits the OPFS write and the `subtle.digest` of the same buffer,
   then records the root in the manifest entry. Hashing the buffer that was
   written (not a re-read of the source) means the stored hash describes what
   landed in OPFS. A streamed byte count that disagrees with the known file size
   fails that file's copy, as a write error does today.
2. `adopt()` (`web/byo-manifest.js:97`): synthesised manifests get no hash field.
   Computing hashes while adopting would read gigabytes on a boot that exists to
   avoid re-importing anybody.
3. Deep check backfill: when the deep check reads a file that has no stored hash
   (adopted install, or hashing was unavailable at import), it records the hash
   of the bytes it just read and rewrites the manifest. This is trust-on-first-use
   and is labelled as such by the existing `inferred` flag semantics: `adopt()`
   already accepts on-disk sizes as the baseline, and backfill accepts on-disk
   bytes once, then guards them from then on. A backfill failure is non-fatal.
4. Hashing failure never fails an import. If `crypto.subtle` is missing or a
   digest rejects, the copy proceeds, the entry gets no `sha256c`, and the
   failure is logged. (Import already requires a secure context and a folder
   picker, so `subtle` should exist; the degrade-to-size-only path keeps that an
   assumption rather than a new way to break imports.)

## 6. Where the expected values come from

Two baselines, with different strength, and the design keeps them separate:

**Stored hash (primary, ships first).** The hash computed at import time from the
player's own files, stored in `.gx-manifest.json` next to the size that is
stored today. No reference data needs shipping, and nothing about the player's
install is assumed: sizes in the wizard already come from the player's copy for
the same reason (`web/byo-assets.js:392`). This tier detects same-size damage
after import. It cannot detect a corrupt source at import time.

**Reference table (second tier, fast follow).** A small table of known-good
digests for the retail `.big` archives, shipped with the site as data (a few
kilobytes: about 22 archive names from `web/byo-groups.js`, each with one or
more accepted `{size, sha256c}` values). It is generated offline by a maintainer
script run against a local retail install (proposed `scripts/make-known-hashes.mjs`,
pointed at an install folder by argument; the install itself is never committed).
Only digests and sizes are committed, never file bytes: a 32-byte digest cannot
reconstruct or substitute for game data, and the repo already publishes archive
sizes in `docs/RESULTS-2026-08-06-byo-wizard-and-findings.md`. Publishing even
that needs maintainer sign-off before the table ships; generating it does not.

Variants are expected, not exceptional: Steam, CD and Origin installs, language
variants, and patch levels may all produce different bytes under one archive
name. The table therefore maps a name to a *list* of accepted values, and a miss
means "not a recognised retail copy", never "corrupt". Loose `Data/` files are
excluded from the table in v1: there are over a hundred of them, they are small,
and players legitimately modify scripts; they get the stored-hash tier only.

Reference mismatches never block an import in v1. At most the import status line
names the archive as unrecognised and continues, because a patched or modded but
working install must not be locked out by a table that has not seen it. The
table's real value is diagnostic: it turns "the game misbehaves" reports into
"SpeechZH.big does not match any known retail copy" reports.

## 7. Cost, measured

Bench run 2026-12-13 on this machine (2-core Intel Xeon per `/proc/cpuinfo`,
headless Chromium 159.0.8154.6 via Playwright, linux x86_64): patterned buffers,
one warmup discarded, one timed run each. These are single-machine figures for
sizing the decision, not guarantees for player hardware.

| Measurement | Result |
|---|---|
| WebCrypto one-shot, 16 MiB | 889 MiB/s |
| WebCrypto one-shot, 64 MiB | 827 MiB/s |
| WebCrypto one-shot, 256 MiB | 686 MiB/s |
| WebCrypto chunked, 4 MiB frames, 64 MiB | 518 MiB/s |
| Pure-JS incremental SHA-256 (bench implementation, verified against WebCrypto on a 200 KiB probe and the `abc` vector) | 34 MiB/s |
| Streaming copy, 64 MiB Blob to OPFS, 4 MiB steps | 98 MiB/s (0.652 s) |
| Same copy with a chunked digest per frame | 99 MiB/s (0.645 s) |

Extrapolated to the measured retail sets (floor 1113 MB, full 2.07 GB per
`docs/RESULTS-2026-08-06-byo-wizard-and-findings.md` section 1):

- Chunked hashing CPU time, serial: about 2.2 s (floor) to 4.1 s (full) at
  518 MiB/s. Interleaved with a copy running at the bench copy rate, the hash is
  not the bottleneck; measured copy-plus-hash matched copy-alone wall time. In
  the worst case (fully serial awaits, fast disk) the added time is one hash pass
  over the bytes, about a fifth of the bench copy time, not a second disk read.
- Pure-JS hashing: about 33 s (floor) to 62 s (full), dominating the import.
  Rejected on this evidence unless a WebCrypto-free fallback is ever needed.
- One-shot WebCrypto: similar CPU time to chunked, but each archive needs a
  whole-file buffer (up to about 318 MiB) and a separate read pass.
- Storage cost: 64 hex chars plus JSON overhead per entry, about 22 archives
  plus loose files; negligible against gigabytes. The reference table is a few
  kilobytes of shipped JS.

Bandwidth cost is zero in both import routes: hashing reads the source the copy
already reads, in the same pass.

## 8. Manifest schema

No schema bump. `read()` currently accepts only `schema === 1`
(`web/byo-manifest.js:34`), and a schema-2 manifest would read as "no manifest"
under the currently deployed code, pushing an existing install back through the
first-run wizard on a rollback. Both new fields are additive and optional:
per-entry `sha256c`, and top-level `hashAlgo` present when any entry carries a
hash. New readers treat a missing field, or an unrecognised `hashAlgo`, as "no
hash for that entry" and fall back to size-only for it. Old readers ignore the
extra fields. Repair merging (`web/byo-assets.js:148`) and played-without
filtering (`web/byo-assets.js:520`) already work by entry and need no change
beyond carrying the new field through the merge.

## 9. Test plan for the implementation

Following the repo's oracle rules (`docs/HARNESS-TRAPS.md`): every check must be
able to fail for the reason it names.

- Framing vectors from section 4 asserted in the browser implementation, and
  cross-checked against an independent Node implementation of the same framing
  in the test harness, so browser and generator cannot drift together.
- Same-size wrong-content file: passes boot `verify()` (unchanged behaviour,
  asserted so the tier boundary is explicit) and fails the deep hash check by
  name. Sabotage form: flip one byte of a stored file at the same length.
- Uneven stream chunks: the same bytes delivered in deliberately uneven pieces
  hash to the same root as exact 4 MiB frames.
- Schema tolerance: a schema-1 manifest with no hash fields reads and verifies
  as today; a manifest with `sha256c` round-trips through write/read; an unknown
  `hashAlgo` degrades to size-only rather than null.
- Adopted install: adopts with no hashes, deep check backfills, second deep
  check passes, byte-flip then fails.
- Import overhead: synthetic large file into OPFS with hashing on and off in
  headless Chromium (the section 7 bench, kept as a harness), asserting a ratio
  bound with wide headroom rather than an absolute time, per the perf-guard
  precedent in `scripts/ci.sh`.
- Reference table (when it ships): generator run against synthetic fixture bytes
  produces the committed format; browser-side compare accepts any listed variant
  and reports an unlisted one as unrecognised, not corrupt.

## 10. Open decisions for agreement

1. Chunked construction (recommended here) versus plain SHA-256 one-shot. The
   chunked root is not `sha256sum`-compatible; that is the price of streaming
   with bounded memory and no vendored code.
2. Stored-hash tier first, reference table as a fast follow (recommended), or
   both in one change. The table needs maintainer time with a retail install
   and sign-off on publishing digests.
3. Frame size 4 MiB versus 16 MiB. Larger frames move toward one-shot rates at
   the cost of a larger in-flight buffer; the implementation step should measure
   both and pick on evidence. Changing it after hashes are stored requires a new
   `hashAlgo` tag, which is why the tag exists.
4. Reference mismatch at import: warn-and-continue (recommended), block, or stay
   silent until the deep check.
5. Deep-check backfill for adopted installs (recommended), or leave adopted
   installs size-only until their next repair or re-import.
