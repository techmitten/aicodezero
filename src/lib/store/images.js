// The images people pick for an App Store submission. Web3Forms only takes
// them inside the submission itself (as base64), so each file is redrawn in
// the browser as a small data URL before it is sent: an icon as a square PNG,
// each screenshot as a JPEG fitted inside a 1200×1200 box. That keeps the
// request well under what Web3Forms (and an email) can carry, whatever the
// person picked. No DOM at import time, so submit.js stays importable in Node.

export const MAX_IMAGE_SOURCE_BYTES = 10 * 1024 * 1024;
// Characters of data URL, prefix included: roughly 300 KB of icon and 340 KB
// of screenshot. Four screenshots plus the icon stay under ~2 MB sent.
export const MAX_ICON_DATA_URL = 400_000;
export const MAX_SCREENSHOT_DATA_URL = 450_000;
const ICON_SIZES = [512, 384, 256, 128];
const SCREENSHOT_MAX_SIDE = 1200;
const SCREENSHOT_SCALES = [1, 0.75, 0.5];
const SCREENSHOT_QUALITIES = [0.82, 0.68];

// What makeStoreIcon/makeStoreScreenshot produce. Anything else (a file
// reference, another site's address) is refused before it reaches Web3Forms.
const IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+=*$/;
export const isStoreImage = (value, max) => typeof value === 'string'
  && value.length <= max
  && IMAGE_DATA_URL_RE.test(value);
export const isStoreIcon = (value) => isStoreImage(value, MAX_ICON_DATA_URL);
export const isStoreScreenshot = (value) => isStoreImage(value, MAX_SCREENSHOT_DATA_URL);

const loadImage = (file) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.onload = () => resolve({ image, release: () => URL.revokeObjectURL(url) });
  image.onerror = () => {
    URL.revokeObjectURL(url);
    reject(new Error('That file isn’t an image AI Code Zero can read. Try a PNG or JPEG.'));
  };
  image.src = url;
});

const checkFile = (file) => {
  if (!file || (file.type && !file.type.startsWith('image/'))) {
    throw new Error('That file isn’t an image. Choose a PNG, JPEG or WebP.');
  }
  if (file.size > MAX_IMAGE_SOURCE_BYTES) throw new Error('That image is too big. Pick one under 10 MB.');
};

// `image` fitted inside a square of `side` pixels, never stretched up.
const fit = (image, side) => {
  const width = image.naturalWidth || side;
  const height = image.naturalHeight || side;
  const scale = Math.min(side / width, side / height, 1);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
};

const canvas = (width, height) => {
  const canvasEl = document.createElement('canvas');
  canvasEl.width = width;
  canvasEl.height = height;
  return canvasEl;
};

// File -> 'data:image/png;base64,...', the whole icon centred on a transparent
// square. PNG keeps transparent and flat icons crisp.
export async function makeStoreIcon(file) {
  checkFile(file);
  const { image, release } = await loadImage(file);
  try {
    const width = image.naturalWidth || 1;
    const height = image.naturalHeight || 1;
    for (const size of ICON_SIZES) {
      const el = canvas(size, size);
      const context = el.getContext('2d');
      context.imageSmoothingQuality = 'high';
      const scale = Math.min(size / width, size / height, 1);
      const w = width * scale;
      const h = height * scale;
      context.drawImage(image, (size - w) / 2, (size - h) / 2, w, h);
      const url = el.toDataURL('image/png');
      if (url.length <= MAX_ICON_DATA_URL) return url;
    }
    throw new Error('That icon couldn’t be prepared. Try a smaller or simpler image.');
  } finally {
    release();
  }
}

// File -> 'data:image/jpeg;base64,...' fitted inside 1200×1200, no cropping.
// JPEG is tried at a few sizes and qualities until the data URL is small enough.
export async function makeStoreScreenshot(file) {
  checkFile(file);
  const { image, release } = await loadImage(file);
  try {
    for (const scale of SCREENSHOT_SCALES) {
      const { width, height } = fit(image, Math.round(SCREENSHOT_MAX_SIDE * scale));
      for (const quality of SCREENSHOT_QUALITIES) {
        const el = canvas(width, height);
        const context = el.getContext('2d');
        // JPEG has no transparency: a white surround beats black.
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, width, height);
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, 0, 0, width, height);
        const url = el.toDataURL('image/jpeg', quality);
        if (url.length <= MAX_SCREENSHOT_DATA_URL) return url;
      }
    }
    throw new Error('That screenshot couldn’t be prepared. Try a smaller image.');
  } finally {
    release();
  }
}
