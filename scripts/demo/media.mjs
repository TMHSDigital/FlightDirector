// pnpm demo:media: retake the demo GIFs and the trailer in docs/images. It records one whole
// tour (pnpm demo:drive mission flights assistant --frames) from a fresh demo instance, then cuts
// it at the tour's markers with ffmpeg (on PATH):
//
//   mission.gif    the mission, from goal to landing (top of the README)
//   demo.gif       the flights: Recent, a saved launch, a card, the Git view
//   assistant.gif  the Assistant: what needs me, and a start it asks about first
//   trailer.mp4    a minute of it, in the order of the website, and site/trailer.vtt, its captions
//
// pnpm demo:media trailer.mp4 retakes only the files named.
// Look at every file before committing it. Run `pnpm build` first.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_PORT, demoRunning } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const images = path.resolve(here, '..', '..', 'docs', 'images');
const site = path.resolve(here, '..', '..', 'site');
const only = process.argv.slice(2);
const wanted = (file) => only.length === 0 || only.includes(file);

// Where each clip starts and ends: the first marker that starts with the text (null: the edge).
const CLIPS = [
  { file: 'mission.gif', from: null, to: 'The board:', width: 880 },
  { file: 'demo.gif', from: 'The board:', to: 'The Assistant,', width: 1100 },
  { file: 'assistant.gif', from: 'The Assistant,', to: null, width: 1100 },
];
const GIF_FPS = 10;
// The trailer's cuts: from a marker (and seconds after it) to another, how fast, and a caption.
const TRAILER = [
  { from: 'Four more:', to: 'billing-service needs', text: 'One click starts four flights.' },
  {
    from: 'billing-service needs',
    to: 'Allowed on the card',
    speed: 0.7,
    text: 'One needs you. It turns red, with its question on a card.',
  },
  { from: 'Allowed on the card', to: 'Git panel:', text: 'Allow it, and it goes on.' },
  {
    from: 'Git panel:',
    to: 'The Assistant,',
    text: 'Read what changed beside the flight that changed it.',
  },
  {
    from: 'The Assistant,',
    to: 'It reads the board',
    after: 1,
    text: 'Ask the Assistant what needs you.',
  },
  {
    from: 'It reads the board',
    to: 'Past its limits',
    speed: 1.4,
    text: 'Or ask it to start a flight.',
  },
  {
    from: 'Past its limits',
    to: 'Allowed: the flight',
    plus: 2,
    text: 'Past your limits, it asks you first.',
  },
  {
    from: 'A mission:',
    to: 'The Flight Director',
    after: 1,
    speed: 1.6,
    text: 'For bigger work, hand over a goal.',
  },
  {
    from: 'The Flight Director',
    to: 'Approved:',
    text: 'A Flight Director plans it. You approve the plan.',
  },
  {
    from: 'Approved:',
    to: 'Landed on main',
    speed: 1.4,
    text: 'Its crew works. You answer only what comes up.',
  },
  { from: 'Landed on main', to: 'The board:', text: 'It lands on your branch.' },
];

if (await demoRunning(DEMO_PORT)) {
  console.error('Stop pnpm demo first: the recording needs a fresh instance of its own.');
  process.exit(1);
}
const work = mkdtempSync(path.join(os.tmpdir(), 'fd-media-'));
try {
  execFileSync(
    process.execPath,
    [path.join(here, 'drive.mjs'), 'mission', 'flights', 'assistant', '--frames', work],
    { stdio: 'inherit' },
  );
  const frames = JSON.parse(readFileSync(path.join(work, 'frames.json'), 'utf8'));
  const markers = JSON.parse(readFileSync(path.join(work, 'markers.json'), 'utf8'));
  const at = (label) => {
    if (label === null) return null;
    const m = markers.find((x) => x.label.startsWith(label));
    if (!m) throw new Error(`No marker starts with "${label}".`);
    return m.t;
  };

  /** An ffmpeg concat list of the frames from `from` to `to` (seconds, null for the edge). */
  function list(name, from, to) {
    const file = path.join(work, `${name}.txt`);
    writeFileSync(file, concat(entries(name, from, to)));
    return file;
  }
  function entries(name, from, to, speed = 1) {
    const shown = frames.filter(
      (f) => (from === null || f.at >= from) && (to === null || f.at < to),
    );
    if (shown.length === 0) throw new Error(`No frames for ${name}.`);
    return shown.map((f, i) => {
      const next = shown[i + 1]?.at ?? to ?? f.at + 2;
      const start = i === 0 ? (from ?? f.at) : f.at;
      return `file 'frames/${f.name}'\nduration ${Math.max(0.01, (next - start) / speed).toFixed(3)}`;
    });
  }
  // The last frame is named again, or ffmpeg drops its duration.
  const concat = (lines) => `${lines.join('\n')}\n${lines.at(-1).split('\n')[0]}\n`;
  const ffmpeg = (...args) =>
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
      stdio: 'inherit',
    });
  const saved = (file) => {
    const mb = statSync(path.join(images, file)).size / 1024 / 1024;
    console.log(`saved docs/images/${file} (${mb.toFixed(1)} MB)`);
  };

  for (const clip of CLIPS.filter((c) => wanted(c.file))) {
    const input = list(clip.file, at(clip.from), at(clip.to));
    ffmpeg(
      ...['-f', 'concat', '-safe', '0', '-i', input],
      '-vf',
      `fps=${GIF_FPS},scale=${clip.width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
      path.join(images, clip.file),
    );
    saved(clip.file);
  }
  if (wanted('trailer.mp4')) {
    const cuts = TRAILER.map((c) => {
      const from = at(c.from) + (c.after ?? 0);
      const to = at(c.to) + (c.plus ?? 0);
      return { ...c, from, to, seconds: (to - from) / (c.speed ?? 1) };
    });
    const input = path.join(work, 'trailer.txt');
    writeFileSync(input, concat(cuts.flatMap((c) => entries('trailer', c.from, c.to, c.speed))));
    ffmpeg(
      ...['-f', 'concat', '-safe', '0', '-i', input],
      ...['-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '26', '-preset', 'slow'],
      ...['-movflags', '+faststart'],
      path.join(images, 'trailer.mp4'),
    );
    saved('trailer.mp4');
    const time = (s) => new Date(s * 1000).toISOString().slice(11, 23);
    let t = 0;
    const cues = cuts.map((c) => {
      const start = t;
      t += c.seconds;
      return `${time(start)} --> ${time(t)}\n${c.text}\n`;
    });
    writeFileSync(path.join(site, 'trailer.vtt'), `WEBVTT\n\n${cues.join('\n')}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
