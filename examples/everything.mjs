// node examples/everything.mjs <url>
// A tour of streamfetch-dl: every feature in about 60 lines. Delete the parts you do not need.
import { StreamFetch, formatBytes, isStreamFetchError } from 'streamfetch-dl';

const url = process.argv[2] ?? 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const yt = await StreamFetch.create(); // yt-dlp + gallery-dl + ffmpeg are fetched and kept up to date for you

try {
  // 1. Read a link
  const info = await yt.getInfo(url);
  console.log(`${info.title} - ${info.author} (${info.qualities.map((q) => q.label).join(', ')})`);

  // 2. Download video, audio, subtitles, thumbnails
  const video = await yt.download(info, { quality: '1080p', outputDir: './downloads' });
  console.log('video   ', video.path, formatBytes(video.sizeBytes));
  const audio = await yt.download(info, { type: 'audio', audioFormat: 'mp3', outputDir: './downloads' });
  console.log('audio   ', audio.path);
  const thumbs = await yt.downloadThumbnails(info, { outputDir: './downloads' });
  console.log(
    'picture ',
    thumbs.map((t) => t.path),
  );

  // 3. Direct links (to hand to a player or another server)
  const links = await yt.getLinks(url);
  console.log('best video link:', links.video[0]?.url ?? links.combined[0]?.url);

  // 4. Structure of playlists / channels / albums
  const tree = await yt.extract(url, { depth: 1 });
  console.log(`${tree.totals.media} items in ${tree.totals.groups} group(s)`);

  // 5. Search any supported site
  const found = await yt.search('lofi hip hop', { limit: 3 });
  console.log(found.entries.map((e) => e.title));

  // 6. Pictures (Instagram, Reddit, Pinterest, Pixiv and hundreds more sites) via gallery-dl
  // const pics = await yt.downloadImages('https://www.reddit.com/r/EarthPorn/', { limit: 5, outputDir: './pictures' });

  // 7. GIF / still frame from the file we just downloaded
  const gif = await yt.makeGif(video.path, { start: 0, duration: 4, width: 480, overwrite: true });
  console.log('gif     ', gif.path);
  const frame = await yt.extractFrame(video.path, { at: 1, format: 'webp', overwrite: true });
  console.log('frame   ', frame.path);

  // 8. Not sure what the link is? Let the package decide (video, audio or a picture gallery)
  // const anything = await yt.downloadAny(url, { outputDir: './downloads' });
} catch (error) {
  if (isStreamFetchError(error)) console.error(`${error.code}: ${error.message}\n-> ${error.hint ?? ''}`);
  else throw error;
} finally {
  await yt.close();
}
