import { DriveApiError, DriveAuthRequired } from './errors.js';

// A small Google Drive v3 REST client: just what project sync needs.
// getToken() returns an access token or throws DriveAuthRequired;
// onUnauthorized() is called when Google rejects one (expired or revoked).

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';
// Above this a body goes as a resumable upload (multipart is meant for
// small files; Drive's limit for it is 5 MB).
const MULTIPART_MAX_BYTES = 4 * 1024 * 1024;

const encoder = new TextEncoder();
const toBytes = (body) => (typeof body === 'string' ? encoder.encode(body) : body);

/** Quotes a value for a Drive search query. */
export const q = (value) => `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export function createDriveApi({ getToken, onUnauthorized = () => {}, fetch: fetchImpl = (...args) => globalThis.fetch(...args) }) {
  async function request(url, init = {}, { allow404 = false } = {}) {
    const token = await getToken();
    const response = await fetchImpl(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
    if (response.status === 401) {
      onUnauthorized();
      throw new DriveAuthRequired();
    }
    if (allow404 && response.status === 404) return null;
    if (!response.ok) {
      let message = '';
      try { message = (await response.json())?.error?.message || ''; } catch { /* not JSON */ }
      if (response.status === 403 && /insufficient|scope/i.test(message)) {
        onUnauthorized();
        throw new DriveAuthRequired();
      }
      throw new DriveApiError(`Google Drive: ${message || `HTTP ${response.status}`}`, response.status);
    }
    return response;
  }

  const json = async (url, init, options) => {
    const response = await request(url, init, options);
    return response && response.json();
  };

  async function listFiles(query, fields) {
    const files = [];
    let pageToken = '';
    do {
      const params = new URLSearchParams({
        q: query,
        fields: `nextPageToken,files(${fields})`,
        pageSize: '1000',
        spaces: 'drive',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await json(`${API}/files?${params}`);
      files.push(...(page.files || []));
      pageToken = page.nextPageToken || '';
    } while (pageToken);
    return files;
  }

  // The folder AI Code Zero made earlier (found by its marker, so renaming or
  // moving it in Drive is fine), or a new one.
  async function findOrCreateFolder({ name, parentId = null, marker }) {
    const query = [
      `mimeType = ${q(FOLDER_MIME)}`,
      'trashed = false',
      `appProperties has { key='aicodezero' and value=${q(marker)} }`,
      ...(parentId ? [`${q(parentId)} in parents`] : []),
    ].join(' and ');
    const [found] = await listFiles(query, 'id');
    if (found) return found.id;
    const created = await json(`${API}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, appProperties: { aicodezero: marker }, ...(parentId ? { parents: [parentId] } : {}) }),
    });
    return created.id;
  }

  // Creates a file (no id) or replaces one's content and metadata.
  // Returns { id, md5Checksum }; null when `id` no longer exists.
  async function upload({ id = null, name, parents, appProperties, mimeType, body }) {
    const bytes = toBytes(body);
    const metadata = { name, ...(appProperties ? { appProperties } : {}), ...(!id && parents ? { parents } : {}) };
    const method = id ? 'PATCH' : 'POST';
    const target = `${UPLOAD}/files${id ? `/${encodeURIComponent(id)}` : ''}`;
    const fields = 'fields=id,md5Checksum';
    if (bytes.length <= MULTIPART_MAX_BYTES) {
      const boundary = `aicodezero-${Math.random().toString(36).slice(2)}`;
      const multipart = new Blob([
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
        `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
        bytes,
        `\r\n--${boundary}--`,
      ]);
      return json(`${target}?uploadType=multipart&${fields}`, {
        method,
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body: multipart,
      }, { allow404: Boolean(id) });
    }
    const session = await request(`${target}?uploadType=resumable&${fields}`, {
      method,
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(bytes.length),
      },
      body: JSON.stringify(metadata),
    }, { allow404: Boolean(id) });
    if (!session) return null;
    const location = session.headers.get('Location');
    if (!location) throw new DriveApiError('Google Drive did not start the upload.', 0);
    return json(location, { method: 'PUT', headers: { 'Content-Type': mimeType }, body: bytes });
  }

  async function download(id) {
    const response = await request(`${API}/files/${encodeURIComponent(id)}?alt=media`, {}, { allow404: true });
    return response && new Uint8Array(await response.arrayBuffer());
  }

  // To Drive's trash, where the user can still restore it for 30 days.
  async function trash(id) {
    await request(`${API}/files/${encodeURIComponent(id)}?fields=id`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    }, { allow404: true });
  }

  async function about() {
    const data = await json(`${API}/about?fields=user(emailAddress,displayName)`);
    return { email: data?.user?.emailAddress || '', name: data?.user?.displayName || '' };
  }

  return { listFiles, findOrCreateFolder, upload, download, trash, about };
}
