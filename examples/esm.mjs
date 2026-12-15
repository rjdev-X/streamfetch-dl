// node examples/esm.mjs <url>   (any site yt-dlp supports)
import { StreamFetch, formatBytes, isStreamFetchError } from 'streamfetch-dl';

const url = process.argv[2] ?? 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const yt = await StreamFetch.create();

const info = await yt.getInfo(url);
console.log(`${info.title} — ${info.author}`);
console.log('Qualities:', info.qualities.map((q) => q.label).join(', '));

yt.on('progress', (p) => process.stdout.write(`\r${p.stage.padEnd(6)} ${p.percent.toFixed(1)}%   `));
yt.on('warning', (w) => console.warn(`\n${w.message}`));

try {
  const video = await yt.download(info, {
    quality: '720p',
    outputDir: './downloads',
    subtitles: { languages: ['en'] }, // saved next to the video when the site has them
  });
  console.log(`\nSaved ${video.path} (${formatBytes(video.sizeBytes)})`);

  const audio = await yt.download(info, {
    type: 'audio',
    audioFormat: 'mp3',
    audioBitrate: '192k',
    outputDir: './downloads',
  });
  console.log(`Saved ${audio.path}`);
} catch (error) {
  if (isStreamFetchError(error)) console.error(`\n${error.code}: ${error.message}\n→ ${error.hint ?? ''}`);
  else throw error;
}
await yt.close();
