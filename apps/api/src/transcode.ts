import { spawn } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ffmpegStatic from 'ffmpeg-static';

const FPS = 30;
const KEYFRAME_SECONDS = 2;
const SEGMENT_SECONDS = 4;
const STDERR_TAIL = 4000;

type Rung = { height: number; kbps: number };

const LADDER: Rung[] = [
  { height: 1080, kbps: 5000 },
  { height: 720, kbps: 2800 },
  { height: 480, kbps: 1400 },
];

/** Never upscales. A source below the lowest rung gets one rendition at its own height. */
export function pickRungs(sourceHeight: number): Rung[] {
  const rungs = LADDER.filter((r) => r.height <= sourceHeight);
  if (rungs.length > 0) return rungs;
  return [{ height: Math.max(2, sourceHeight - (sourceHeight % 2)), kbps: 1400 }];
}

type FfmpegResult = { code: number | null; stderr: string };

/** Settles only once the process is gone, so its files can be deleted on Windows. */
function runFfmpeg(args: string[], cwd?: string, signal?: AbortSignal): Promise<FfmpegResult> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    // The types are wrong for an ESM import of this CommonJS package; at runtime it is a string.
    const bin = ffmpegStatic as unknown as string | null;
    if (!bin) throw new Error('ffmpeg-static has no binary for this platform');

    const child = spawn(bin, ['-nostdin', '-hide_banner', '-nostats', ...args], {
      cwd,
      signal,
      killSignal: 'SIGKILL',
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    if (child.pid !== undefined) {
      try {
        // Live calls on the same machine come first.
        os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // Already exited, or not permitted. Only an optimisation.
      }
    }

    let stderr = '';
    let failure: Error | undefined;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL);
    });
    child.on('error', (err) => (failure = err));
    child.on('close', (code) => (failure ? reject(failure) : resolve({ code, stderr })));
  });
}

type SourceInfo = { width: number; height: number; hasAudio: boolean };

async function probe(input: string, signal?: AbortSignal): Promise<SourceInfo> {
  // Without an output ffmpeg describes the input and then always exits with an error.
  const { stderr } = await runFfmpeg(['-i', input], undefined, signal);
  const video = /Stream #0:\d+.*: Video: .*?, (\d+)x(\d+)/.exec(stderr);
  if (!video) throw new Error(`no readable video stream in the source: ${stderr.trim()}`);
  return {
    width: Number(video[1]),
    height: Number(video[2]),
    hasAudio: /Stream #0:\d+.*: Audio: /.test(stderr),
  };
}

/**
 * Writes master.m3u8, v0/index.m3u8, v0/seg_000.ts... into `outDir`, highest quality first.
 * Rejects with an AbortError if `signal` fires.
 */
export async function transcodeToHls(
  inputPath: string,
  outDir: string,
  signal?: AbortSignal,
): Promise<{ rungs: Rung[] }> {
  const input = path.resolve(inputPath);
  const source = await probe(input, signal);
  const rungs = pickRungs(source.height);
  await Promise.all(rungs.map((_, i) => mkdir(path.join(outDir, `v${i}`), { recursive: true })));

  // About half the cores, shared between the encoders.
  const threads = String(Math.max(1, Math.floor(os.availableParallelism() / 2 / rungs.length)));

  // A constant frame rate starting at zero puts keyframes and segment cuts at the same
  // times in every rendition, even for variable frame rate sources.
  const filters = [
    `[0:v:0]fps=${FPS}:start_time=0,split=${rungs.length}${rungs.map((_, i) => `[s${i}]`).join('')}`,
    ...rungs.map((r, i) => `[s${i}]scale=-2:${r.height},setsar=1,format=yuv420p[v${i}]`),
  ];

  const gop = String(FPS * KEYFRAME_SECONDS);
  const args = [
    '-loglevel', 'warning',
    '-threads', '2', // decoder
    '-i', input,
    '-filter_complex_threads', '2',
    '-filter_complex', filters.join(';'),
    ...rungs.flatMap((r, i) => [
      '-map', `[v${i}]`,
      `-b:v:${i}`, `${r.kbps}k`,
      `-maxrate:v:${i}`, `${r.kbps}k`,
      `-bufsize:v:${i}`, `${r.kbps * 2}k`,
      ...(source.hasAudio ? ['-map', '0:a:0'] : []),
    ]),
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-profile:v', 'high',
    '-threads:v', threads,
    '-g', gop,
    '-keyint_min', gop,
    '-sc_threshold', '0',
    ...(source.hasAudio
      ? ['-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000', '-af', 'aresample=async=1:first_pts=0']
      : []),
    '-f', 'hls',
    '-hls_time', String(SEGMENT_SECONDS),
    '-hls_playlist_type', 'vod',
    '-hls_flags', 'independent_segments',
    '-hls_segment_filename', 'v%v/seg_%03d.ts',
    '-master_pl_name', 'master.m3u8',
    '-var_stream_map', rungs.map((_, i) => (source.hasAudio ? `v:${i},a:${i}` : `v:${i}`)).join(' '),
    'v%v/index.m3u8',
  ];

  // Output paths are relative to cwd, so drive letters, spaces and '%' in outDir never
  // reach ffmpeg's filename templates.
  const { code, stderr } = await runFfmpeg(args, outDir, signal);
  if (code !== 0) throw new Error(`ffmpeg exited with ${code}: ${stderr.trim()}`);
  await access(path.join(outDir, 'master.m3u8')).catch(() => {
    throw new Error(`ffmpeg produced no output: ${stderr.trim()}`);
  });
  return { rungs };
}
