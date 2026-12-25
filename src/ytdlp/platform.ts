/** Which yt-dlp release asset runs on this machine (standalone builds need no Python). */
export interface PlatformInfo {
  platform: NodeJS.Platform;
  arch: string;
  musl?: boolean;
}

export function detectMusl(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
    return report?.header?.glibcVersionRuntime === undefined;
  } catch {
    return false;
  }
}

/** Returns undefined when no standalone build exists (the Python zipapp is the fallback). */
export function releaseAsset(info: PlatformInfo = { platform: process.platform, arch: process.arch }):
  | {
      asset: string;
      binary: string;
    }
  | undefined {
  const { platform, arch } = info;
  if (platform === 'win32') {
    if (arch === 'x64') return { asset: 'yt-dlp.exe', binary: 'yt-dlp.exe' };
    if (arch === 'arm64') return { asset: 'yt-dlp_arm64.exe', binary: 'yt-dlp.exe' };
    if (arch === 'ia32') return { asset: 'yt-dlp_x86.exe', binary: 'yt-dlp.exe' };
    return undefined;
  }
  if (platform === 'darwin') return { asset: 'yt-dlp_macos', binary: 'yt-dlp' };
  if (platform === 'linux') {
    const musl = info.musl ?? detectMusl();
    if (arch === 'x64') return { asset: musl ? 'yt-dlp_musllinux' : 'yt-dlp_linux', binary: 'yt-dlp' };
    if (arch === 'arm64')
      return { asset: musl ? 'yt-dlp_musllinux_aarch64' : 'yt-dlp_linux_aarch64', binary: 'yt-dlp' };
    if (arch === 'arm' && !musl) return { asset: 'yt-dlp_linux_armv7l', binary: 'yt-dlp' };
    return undefined;
  }
  return undefined;
}

/**
 * The one-directory build of the same platforms (a zip with the program and an `_internal` folder). It needs no
 * unpacking into the temp folder on every start, so it starts faster and works on tiny `/tmp` partitions.
 */
export function releaseZip(info: PlatformInfo = { platform: process.platform, arch: process.arch }):
  | {
      asset: string;
    }
  | undefined {
  const { platform, arch } = info;
  if (platform === 'win32') {
    if (arch === 'x64') return { asset: 'yt-dlp_win.zip' };
    if (arch === 'arm64') return { asset: 'yt-dlp_win_arm64.zip' };
    if (arch === 'ia32') return { asset: 'yt-dlp_win_x86.zip' };
    return undefined;
  }
  if (platform === 'darwin') return { asset: 'yt-dlp_macos.zip' };
  if (platform === 'linux') {
    const musl = info.musl ?? detectMusl();
    if (arch === 'x64') return { asset: musl ? 'yt-dlp_musllinux.zip' : 'yt-dlp_linux.zip' };
    if (arch === 'arm64')
      return { asset: musl ? 'yt-dlp_musllinux_aarch64.zip' : 'yt-dlp_linux_aarch64.zip' };
    if (arch === 'arm' && !musl) return { asset: 'yt-dlp_linux_armv7l.zip' };
    return undefined;
  }
  return undefined;
}

/** `2026.11.23` (or `2026.11.23.123456` for nightlies) → epoch ms, undefined if unparsable. */
export function versionDate(version: string): number | undefined {
  const match = /^(\d{4})\.(\d{2})\.(\d{2})/.exec(version.trim());
  if (!match) return undefined;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(time) ? time : undefined;
}
