import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import ffmpegStatic from 'ffmpeg-static';
import { pickRungs, transcodeToHls } from '../src/transcode.js';

const exec = promisify(execFile);
const ffmpeg = (...args: string[]) =>
  exec(ffmpegStatic as unknown as string, ['-nostdin', '-hide_banner', ...args], {
    maxBuffer: 64 * 1024 * 1024,
  });

let root: string;
before(async () => {
  // A space and a '%' because both are awkward in ffmpeg output paths.
  root = await mkdtemp(path.join(os.tmpdir(), 'voxel test %v '));
});
after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

type Source = { size: string; rate: string; seconds: number; audio: boolean; filter?: string };

async function transcodeSample(name: string, source: Source) {
  const input = path.join(root, `${name}.mp4`);
  const out = path.join(root, name);
  await mkdir(out);
  await ffmpeg(
    '-f', 'lavfi', '-i', `testsrc2=size=${source.size}:rate=${source.rate}`,
    ...(source.audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440'] : []),
    ...(source.filter ? ['-vf', source.filter, '-fps_mode', 'vfr'] : []),
    '-t', String(source.seconds),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', input,
  );
  await transcodeToHls(input, out);
  return out;
}

/** Decodes a rendition through its playlist. Any decode error rejects. */
async function decode(out: string, rendition: number) {
  const { stderr } = await ffmpeg(
    '-xerror', '-copyts', '-i', path.join(out, `v${rendition}`, 'index.m3u8'),
    '-map', '0:v', '-fps_mode', 'passthrough', '-vf', 'showinfo', '-f', 'null', '-',
  );
  const frames = [...stderr.matchAll(/pts_time:([\d.]+).*iskey:(\d)/g)];
  return {
    count: frames.length,
    keyframes: frames.filter((m) => m[2] === '1').map((m) => Number(m[1])),
  };
}

/** The first video timestamp of each segment file. */
async function segmentStarts(out: string, rendition: number) {
  const dir = path.join(out, `v${rendition}`);
  const segments = (await readdir(dir)).filter((f) => f.endsWith('.ts')).sort();
  return Promise.all(
    segments.map(async (file) => {
      const { stdout } = await ffmpeg(
        '-copyts', '-i', path.join(dir, file), '-map', '0:v', '-c', 'copy', '-f', 'framecrc', '-',
      );
      const timeBase = /#tb 0: (\d+)\/(\d+)/.exec(stdout)!;
      const pts = [...stdout.matchAll(/^0,\s*-?\d+,\s*(-?\d+),/gm)].map((m) => Number(m[1]));
      return (Math.min(...pts) * Number(timeBase[1])) / Number(timeBase[2]);
    }),
  );
}

const resolutions = (master: string) =>
  [...master.matchAll(/RESOLUTION=(\d+x\d+)/g)].map((m) => m[1]);

function assertClose(actual: number[], expected: number[], what: string) {
  assert.equal(actual.length, expected.length, `${what}: ${actual} vs ${expected}`);
  actual.forEach((t, i) => assert.ok(Math.abs(t - expected[i]!) < 0.001, `${what}: ${actual}`));
}

test('rungs never upscale and there is always one', () => {
  const heights = (h: number) => pickRungs(h).map((r) => r.height);
  assert.deepEqual(heights(2160), [1080, 720, 480]);
  assert.deepEqual(heights(1080), [1080, 720, 480]);
  assert.deepEqual(heights(1079), [720, 480]);
  assert.deepEqual(heights(480), [480]);
  assert.deepEqual(heights(361), [360]);
});

test('1080p with audio: three aligned renditions that decode', async () => {
  // 29.97 fps does not divide evenly into 2 s keyframe intervals.
  const out = await transcodeSample('full', {
    size: '1920x1080', rate: '30000/1001', seconds: 9, audio: true,
  });

  const master = await readFile(path.join(out, 'master.m3u8'), 'utf8');
  assert.deepEqual(resolutions(master), ['1920x1080', '1280x720', '854x480']);
  assert.match(master, /CODECS="avc1\.[^"]+,mp4a/);
  assert.match(master, /^v0\/index\.m3u8\r?$/m);
  assert.deepEqual((await readdir(path.join(out, 'v0'))).sort(), [
    'index.m3u8', 'seg_000.ts', 'seg_001.ts', 'seg_002.ts',
  ]);

  const starts = await Promise.all([0, 1, 2].map((v) => segmentStarts(out, v)));
  const t0 = starts[0]![0]!;
  for (const [v, s] of starts.entries()) {
    assertClose(s, [t0, t0 + 4, t0 + 8], `v${v} segment starts`);
    const { count, keyframes } = await decode(out, v);
    assertClose(keyframes, [0, 2, 4, 6, 8].map((t) => t0 + t), `v${v} keyframes`);
    assert.ok(Math.abs(count - 270) <= 2, `v${v} decoded ${count} frames`);
    const playlist = await readFile(path.join(out, `v${v}`, 'index.m3u8'), 'utf8');
    assert.match(playlist, /#EXT-X-ENDLIST/);
  }

  // Audio decodes too; -map fails if the stream is missing.
  await ffmpeg('-xerror', '-i', path.join(out, 'v2', 'index.m3u8'), '-map', '0:a', '-f', 'null', '-');
});

test('variable frame rate without audio: still aligned', async () => {
  const out = await transcodeSample('vfr', {
    size: '1280x720', rate: '25', seconds: 9, audio: false,
    filter: "select='not(between(t,1.5,2.6))*(lt(t,5)+not(mod(n,3)))'",
  });
  const master = await readFile(path.join(out, 'master.m3u8'), 'utf8');
  assert.deepEqual(resolutions(master), ['1280x720', '854x480']);
  assert.doesNotMatch(master, /mp4a/);

  const [a, b] = await Promise.all([segmentStarts(out, 0), segmentStarts(out, 1)]);
  assertClose(a!, [a![0]!, a![0]! + 4, a![0]! + 8], 'segment starts');
  assertClose(b!, a!, 'segment starts across renditions');
});

test('small source with odd dimensions: one rendition at its own size, yuv420p', async () => {
  const input = path.join(root, 'small.mp4');
  const out = path.join(root, 'small');
  await mkdir(out);
  await ffmpeg(
    '-f', 'lavfi', '-i', 'testsrc2=size=321x181:rate=15', '-t', '3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv444p', input,
  );
  await transcodeToHls(input, out);
  const master = await readFile(path.join(out, 'master.m3u8'), 'utf8');
  assert.deepEqual(resolutions(master), ['320x180']);
  assert.ok((await decode(out, 0)).count > 0);
  const { stderr } = await ffmpeg('-i', path.join(out, 'v0', 'index.m3u8'), '-t', '0', '-f', 'null', '-');
  assert.match(stderr, /Video: h264.*yuv420p/);
});

test('an unreadable source is rejected with what ffmpeg said', async () => {
  const input = path.join(root, 'bad.mp4');
  await writeFile(input, 'not a video');
  await assert.rejects(transcodeToHls(input, root), /Invalid data found/);
});

test('aborting stops the transcode and releases its files', async () => {
  const input = path.join(root, 'long.mp4');
  const out = path.join(root, 'aborted');
  await mkdir(out);
  await ffmpeg(
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '60',
    '-c:v', 'libx264', '-preset', 'ultrafast', input,
  );
  const abort = new AbortController();
  const running = transcodeToHls(input, out, abort.signal);
  setTimeout(() => abort.abort(), 700);
  await assert.rejects(running, { name: 'AbortError' });
  await rm(out, { recursive: true }); // fails on Windows if ffmpeg still has files open
});
