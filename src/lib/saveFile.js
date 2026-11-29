// Hands a finished file (an export, a backup) to the user.
//
// Desktop and browser: a download link, as before. Android: the WebView
// ignores <a download> on blob: URLs and Capacitor has no download handler,
// so the file is written to the app's cache and offered through the share
// sheet, where the user picks Files, Drive, email and so on. The cache is the
// only folder the FileProvider exposes (android/.../res/xml/file_paths.xml).

export const isAndroidApp = () => window.Capacitor?.getPlatform?.() === 'android';

function downloadLink(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function shareOnAndroid(blob, fileName) {
  const [{ Filesystem, Directory }, { Share }, { bytesToBase64 }] = await Promise.all([
    import('@capacitor/filesystem'),
    import('@capacitor/share'),
    import('./siteImages.js'),
  ]);
  const safeName = fileName.replace(/[\\/:*?"<>|]+/g, '-') || 'aicodezero-export';
  const { uri } = await Filesystem.writeFile({
    directory: Directory.Cache,
    path: `exports/${safeName}`,
    data: bytesToBase64(new Uint8Array(await blob.arrayBuffer())),
    recursive: true,
  });
  try {
    await Share.share({ title: safeName, files: [uri] });
  } catch (error) {
    // Closing the sheet rejects with "Share canceled"; that's the user's choice, not a failure.
    if (!/cancel/i.test(String(error?.message || error))) throw error;
  }
}

// Resolves once the file is downloaded (desktop/browser) or the share sheet closes (Android).
export async function saveFile(blob, fileName) {
  if (isAndroidApp()) await shareOnAndroid(blob, fileName);
  else downloadLink(blob, fileName);
}
