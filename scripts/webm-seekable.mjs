// Makes a browser-recorded WebM seekable. MediaRecorder writes a "live" file: no duration, no seek index (Cues),
// and Segment/Cluster sizes left unknown, so players can't scrub it. This rewrites it with known sizes, a Duration,
// a SeekHead and Cues pointing at every cluster that starts with a video keyframe. No dependencies.
//   node scripts/webm-seekable.mjs in.webm [out.webm]     (out defaults to in, rewritten in place)
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ID = { EBML: 0x1a45dfa3, Segment: 0x18538067, SeekHead: 0x114d9b74, Info: 0x1549a966, Tracks: 0x1654ae6b, Cluster: 0x1f43b675, Cues: 0x1c53bb6b, Void: 0xec, Tags: 0x1254c367, Chapters: 0x1043a770, Attachments: 0x1941a469,
  Timecode: 0xe7, SimpleBlock: 0xa3, BlockGroup: 0xa0, Block: 0xa1, TimecodeScale: 0x2ad7b1, Duration: 0x4489, TrackEntry: 0xae, TrackNumber: 0xd7, TrackType: 0x83 };
const LEVEL1 = new Set([ID.SeekHead, ID.Info, ID.Tracks, ID.Cluster, ID.Cues, ID.Tags, ID.Chapters, ID.Attachments, ID.Void]);

function readVint(b, p) {
  const first = b[p];
  let len = 1, mask = 0x80;
  while (len <= 8 && !(first & mask)) (len++, (mask >>= 1));
  if (len > 8) throw new Error('bad EBML length at ' + p);
  let v = first & (mask - 1), allOnes = v === mask - 1;
  for (let i = 1; i < len; i++) ((v = v * 256 + b[p + i]), b[p + i] !== 0xff && (allOnes = false));
  return { len, value: allOnes ? -1 : v }; // -1 = unknown size
}
function readId(b, p) {
  const first = b[p];
  let len = 1, mask = 0x80;
  while (len <= 4 && !(first & mask)) (len++, (mask >>= 1));
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + b[p + i];
  return { len, value: v };
}
// children of [start, end): when end is unknown (-1), stop at the first element that belongs to a parent level
function children(b, start, end, stopAt) {
  const out = [];
  let p = start;
  while (p < (end < 0 ? b.length : end)) {
    const id = readId(b, p);
    if (end < 0 && stopAt.has(id.value)) break;
    const sz = readVint(b, p + id.len);
    const dataStart = p + id.len + sz.len;
    let dataEnd = sz.value < 0 ? -1 : dataStart + sz.value;
    const el = { id: id.value, start: p, dataStart, dataEnd };
    if (dataEnd < 0) {
      // an unknown-size element (a live Cluster): it ends where the next level-1 element begins
      const kids = children(b, dataStart, -1, id.value === ID.Segment ? new Set([ID.EBML, ID.Segment]) : LEVEL1);
      dataEnd = kids.length ? kids[kids.length - 1].end : dataStart;
      el.dataEnd = dataEnd;
      el.kids = kids;
    }
    el.end = dataEnd;
    out.push(el);
    p = dataEnd;
  }
  return out;
}

const idBytes = (id) => { const a = []; while (id > 0) (a.unshift(id & 0xff), (id = Math.floor(id / 256))); return Buffer.from(a); };
const sizeBytes = (n, width = 0) => {
  let len = width || 1;
  while (!width && n >= 2 ** (7 * len) - 1) len++;
  const a = Buffer.alloc(len);
  for (let i = len - 1, v = n; i >= 0; i--, v = Math.floor(v / 256)) a[i] = v & 0xff;
  a[0] |= 0x80 >> (len - 1);
  return a;
};
const el = (id, data, width) => Buffer.concat([idBytes(id), sizeBytes(data.length, width), data]);
const uint = (id, n, bytes = 0) => {
  let len = bytes || 1;
  while (!bytes && n >= 2 ** (8 * len)) len++;
  const a = Buffer.alloc(len);
  for (let i = len - 1, v = n; i >= 0; i--, v = Math.floor(v / 256)) a[i] = v & 0xff;
  return el(id, a);
};
const float = (id, x) => { const a = Buffer.alloc(8); a.writeDoubleBE(x); return el(id, a); };
const readUint = (b, e) => { let v = 0; for (let i = e.dataStart; i < e.dataEnd; i++) v = v * 256 + b[i]; return v; };

export function makeSeekable(input) {
  const b = Buffer.from(input);
  const top = children(b, 0, b.length, new Set());
  const ebml = top.find((e) => e.id === ID.EBML), seg = top.find((e) => e.id === ID.Segment);
  if (!ebml || !seg) throw new Error('not a WebM file');
  const parts = seg.kids || children(b, seg.dataStart, seg.dataEnd, new Set());
  const info = parts.find((e) => e.id === ID.Info), tracks = parts.find((e) => e.id === ID.Tracks);
  const clusters = parts.filter((e) => e.id === ID.Cluster);
  if (!info || !tracks || !clusters.length) throw new Error('WebM has no Info, Tracks or Clusters');

  // the video track: a TrackEntry with TrackType 1
  let videoTrack = 1;
  for (const t of children(b, tracks.dataStart, tracks.dataEnd, new Set()).filter((e) => e.id === ID.TrackEntry)) {
    const f = children(b, t.dataStart, t.dataEnd, new Set());
    const type = f.find((e) => e.id === ID.TrackType), num = f.find((e) => e.id === ID.TrackNumber);
    if (type && num && readUint(b, type) === 1) videoTrack = readUint(b, num);
  }

  // clusters, rewritten with a known size; note their time, whether they start on a video keyframe, and the last block time
  let lastTime = 0, keyframes = 0;
  const out = clusters.map((c) => {
    const kids = c.kids || children(b, c.dataStart, c.dataEnd, new Set());
    const tc = kids.find((e) => e.id === ID.Timecode);
    const time = tc ? readUint(b, tc) : 0;
    let key = false, seenVideo = false;
    for (const k of kids) {
      // a SimpleBlock flags keyframes itself; a BlockGroup (Chrome's choice for VP9) is a keyframe when it has no ReferenceBlock
      let block = k, isKey;
      if (k.id === ID.SimpleBlock) isKey = (blk) => !!(b[blk.dataStart + readVint(b, blk.dataStart).len + 2] & 0x80);
      else if (k.id === ID.BlockGroup) {
        const g = children(b, k.dataStart, k.dataEnd, new Set());
        block = g.find((e) => e.id === ID.Block);
        if (!block) continue;
        isKey = () => !g.some((e) => e.id === 0xfb);
      } else continue;
      const track = readVint(b, block.dataStart);
      const rel = b.readInt16BE(block.dataStart + track.len);
      lastTime = Math.max(lastTime, time + rel);
      if (track.value === videoTrack && !seenVideo) {
        seenVideo = true;
        if (isKey(block)) (key = true), keyframes++;
      }
    }
    return { time, key, data: el(ID.Cluster, b.subarray(c.dataStart, c.dataEnd)) };
  });

  // Info with a Duration (in TimecodeScale units; MediaRecorder uses the 1 ms default)
  const infoKids = children(b, info.dataStart, info.dataEnd, new Set()).filter((e) => e.id !== ID.Duration);
  const infoData = Buffer.concat([...infoKids.map((k) => b.subarray(k.start, k.end)), float(ID.Duration, lastTime + 34)]);
  const infoEl = el(ID.Info, infoData);
  const tracksEl = b.subarray(tracks.start, tracks.end);

  // fixed-width positions (8 bytes) so the sizes don't depend on the offsets they hold
  const cueEl = (clusterPos) => el(ID.Cues, Buffer.concat(out.filter((c) => c.key).map((c, i) => el(0xbb, Buffer.concat([uint(0xb3, c.time, 8), el(0xb7, Buffer.concat([uint(0xf7, videoTrack, 1), uint(0xf1, clusterPos[out.indexOf(c)], 8)]))])))), 8);
  const seekEl = (pos) => el(ID.SeekHead, Buffer.concat([[ID.Info, pos.info], [ID.Tracks, pos.tracks], [ID.Cues, pos.cues]].map(([id, p]) => el(0x4dbb, Buffer.concat([el(0x53ab, idBytes(id)), uint(0x53ac, p, 8)])))), 8);

  const seekLen = seekEl({ info: 0, tracks: 0, cues: 0 }).length;
  const cuesLen = cueEl(out.map(() => 0)).length;
  const pos = { info: seekLen, tracks: seekLen + infoEl.length, cues: seekLen + infoEl.length + tracksEl.length };
  let p = pos.cues + cuesLen;
  const clusterPos = out.map((c) => { const at = p; p += c.data.length; return at; });
  const body = Buffer.concat([seekEl(pos), infoEl, tracksEl, cueEl(clusterPos), ...out.map((c) => c.data)]);
  const result = Buffer.concat([b.subarray(ebml.start, ebml.end), el(ID.Segment, body, 8)]);
  return { buffer: result, seconds: (lastTime + 34) / 1000, clusters: out.length, cues: keyframes };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const [, , inFile, outFile = inFile] = process.argv;
  if (!inFile) (console.error('usage: node scripts/webm-seekable.mjs in.webm [out.webm]'), process.exit(2));
  const r = makeSeekable(fs.readFileSync(inFile));
  fs.writeFileSync(outFile, r.buffer);
  console.log(`${outFile}: ${r.seconds.toFixed(1)} s, ${r.clusters} clusters, ${r.cues} seek points`);
}
