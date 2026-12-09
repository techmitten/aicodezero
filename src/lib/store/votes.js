// App Store votes from the page (electron/server/storeApi.js). Every host
// answers /api/store/*: the hosted Worker from its database, the others by
// passing the request on to it.

const readJson = async (response) => {
  try {
    return await response.json();
  } catch {
    return {};
  }
};

const counts = (body) => ({ up: Number(body?.up) || 0, down: Number(body?.down) || 0 });

// -> { [slug]: { up, down } }, or {} when they can't be loaded.
export async function fetchRatings({ signal } = {}) {
  try {
    const response = await fetch('/api/store/ratings', { signal });
    if (!response.ok) return {};
    const body = await readJson(response);
    return body && typeof body.ratings === 'object' && body.ratings ? body.ratings : {};
  } catch {
    return {};
  }
}

// -> { up, down, mine } (mine: 1, -1 or 0) or throws with a message.
export async function fetchVotes(slug, { signal } = {}) {
  const response = await fetch(`/api/store/votes?app=${encodeURIComponent(slug)}`, { signal });
  const body = await readJson(response);
  if (!response.ok) throw new Error(body.error || 'Votes can’t be loaded right now.');
  return { ...counts(body), mine: Number(body.mine) || 0 };
}

// vote: 1 (up), -1 (down) or 0 (take it back).
// -> { ok: true, up, down, mine } | { ok: false, message }. Never throws.
export async function postVote(app, vote, { signal } = {}) {
  try {
    const response = await fetch('/api/store/votes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app, vote }),
      signal,
    });
    const body = await readJson(response);
    if (!response.ok) return { ok: false, message: body.error || 'Your vote couldn’t be saved. Try again in a moment.' };
    return { ok: true, ...counts(body), mine: Number(body.mine) || 0 };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { ok: false, message: 'Your vote couldn’t be saved. Check your connection and try again.' };
  }
}
