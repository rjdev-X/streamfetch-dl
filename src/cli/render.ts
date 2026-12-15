import pc from 'picocolors';
import { formatVideoCodec } from '../selector/compat.js';
import { estimateSize } from '../selector/qualities.js';
import type { PlaylistInfo, VideoInfo } from '../types.js';
import { formatBytes } from '../utils/bytes.js';
import { formatDuration } from '../utils/time.js';
import { plural, table } from './output.js';

export function summaryLine(info: VideoInfo): string {
  const parts = [info.author, info.durationSec ? formatDuration(info.durationSec) : '', info.extractor];
  if (info.viewCount !== undefined) parts.push(`${info.viewCount.toLocaleString('en-US')} views`);
  if (info.isLive) parts.push(pc.red('LIVE'));
  return parts.filter(Boolean).join(' · ');
}

export function renderFormatList(info: VideoInfo): string {
  const out: string[] = [];
  out.push(pc.bold(info.title), pc.dim(`${summaryLine(info)} · ${info.id}`), '');

  if (info.qualities.length) {
    out.push(pc.bold('Video qualities'));
    out.push(
      table(
        info.qualities.map((q) => [
          `  ${pc.cyan(q.label)}`,
          q.codecs.join(', '),
          q.estSizeBytes ? `~${formatBytes(q.estSizeBytes)}` : '',
        ]),
      ),
      '',
    );
  }
  if (info.audioQualities.length) {
    out.push(pc.bold('Audio'));
    out.push(
      table(
        info.audioQualities.map((a) => [
          `  ${pc.cyan(a.label)}`,
          `id ${a.id}`,
          a.container,
          a.estSizeBytes ? `~${formatBytes(a.estSizeBytes)}` : '',
        ]),
      ),
      '',
    );
  }

  const rows = [
    ['  id', 'kind', 'ext', 'proto', 'codec', 'resolution', 'fps', 'bitrate', 'size', ''].map((h) =>
      pc.dim(h),
    ),
  ];
  const sorted = [...info.formats].sort(
    (a, b) =>
      (a.kind === 'audio' ? 1 : 0) - (b.kind === 'audio' ? 1 : 0) ||
      (b.height ?? 0) - (a.height ?? 0) ||
      b.bitrate - a.bitrate,
  );
  for (const f of sorted) {
    const codec =
      f.kind === 'audio'
        ? (f.acodec ?? '')
        : `${f.vcodec ?? ''}${f.kind === 'muxed' && f.acodec ? `+${f.acodec}` : ''}`;
    const notes = [
      f.hdr ? (f.dynamicRange ?? 'HDR') : '',
      f.isDrc ? 'DRC' : '',
      f.audioTrack ? f.audioTrack.name : '',
    ]
      .filter(Boolean)
      .join(' ');
    rows.push([
      `  ${f.id}`,
      f.kind,
      f.container,
      f.protocol,
      codec || formatVideoCodec(f),
      f.width && f.height ? `${f.width}x${f.height}` : '',
      f.fps ? String(f.fps) : '',
      f.avgBitrate || f.bitrate ? `${Math.round((f.avgBitrate ?? f.bitrate) / 1000)}k` : '',
      formatBytes(estimateSize(f, info.durationSec)),
      notes,
    ]);
  }
  out.push(pc.bold('Formats'), table(rows));
  const manual = info.subtitles.filter((t) => !t.auto);
  const auto = info.subtitles.filter((t) => t.auto);
  if (manual.length || auto.length) {
    out.push('', pc.bold('Subtitles'));
    if (manual.length) out.push(`  ${manual.map((t) => t.lang).join(', ')}`);
    if (auto.length) out.push(`  ${pc.dim(`auto: ${auto.length} languages`)}`);
  }
  return out.join('\n');
}

export function infoToJson(info: VideoInfo): string {
  return JSON.stringify(info, null, 2);
}

export function renderPlaylist(playlist: PlaylistInfo): string {
  const rows = playlist.entries.map((e, i) => [
    pc.dim(String(i + 1).padStart(3)),
    e.id,
    e.durationSec ? formatDuration(e.durationSec) : '',
    e.title,
  ]);
  return [
    pc.bold(playlist.title),
    pc.dim(`${plural(playlist.entries.length, 'video')}${playlist.author ? ` · ${playlist.author}` : ''}`),
    '',
    table(rows),
  ].join('\n');
}
