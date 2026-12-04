// Is this a .deb install? The update notice uses this to tell people how to
// update: download the new .deb and install it by hand. A .deb can't update
// itself, since that needs the user's password.
//
// A packaged Linux build that isn't running as an AppImage, a snap (snapd
// sets SNAP), or a Flatpak (Flatpak sets FLATPAK_ID) came from the .deb, the
// only other Linux target in electron-builder.yml.
export function debInstall({ isPackaged, platform = process.platform, env = process.env }) {
  if (!isPackaged || platform !== 'linux' || env.APPIMAGE || env.SNAP || env.FLATPAK_ID) return null;
  return { deb: true };
}
