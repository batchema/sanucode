// Excalidraw reads this global when its module runs, and otherwise fetches fonts from a CDN.
// vite.config.ts serves the package's fonts here, so import this file before the package.
Object.assign(window, {
  EXCALIDRAW_ASSET_PATH: new URL("/excalidraw/", window.location.href).href,
});
