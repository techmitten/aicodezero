// App Store ratings and reviews from the page (electron/server/storeApi.js).
// Every host answers /api/store/*: the hosted Worker from its database, the
// others by passing the request on to it.

const readJson = async (response) => {
  try {
    return await response.json();
  } catch {
    return {};
  }
};

// -> { [slug]: { average, count } }, or {} when they can't be loaded (the
// cards then just show no stars).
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

const authHeaders = (token) => (token ? { authorization: `Bearer ${token}` } : {});

// -> { average, count, histogram, reviews, mine } or throws with a message.
export async function fetchReviews(slug, { token, signal } = {}) {
  const response = await fetch(`/api/store/reviews?app=${encodeURIComponent(slug)}`, {
    headers: authHeaders(token),
    signal,
  });
  const body = await readJson(response);
  if (!response.ok) throw new Error(body.error || 'Reviews can’t be loaded right now.');
  return {
    average: Number(body.average) || 0,
    count: Number(body.count) || 0,
    histogram: Array.isArray(body.histogram) ? body.histogram.map((n) => Number(n) || 0) : [0, 0, 0, 0, 0],
    reviews: Array.isArray(body.reviews) ? body.reviews : [],
    mine: body.mine || null,
  };
}

// -> { ok: true, review } | { ok: false, message }. Never throws.
export async function postReview({ app, name, rating, body }, { token, signal } = {}) {
  try {
    const response = await fetch('/api/store/reviews', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders(token) },
      body: JSON.stringify({ app, name, rating, body }),
      signal,
    });
    const result = await readJson(response);
    if (!response.ok) return { ok: false, message: result.error || 'Your review couldn’t be posted. Try again in a moment.' };
    return { ok: true, review: result.review };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { ok: false, message: 'Your review couldn’t be posted. Check your connection and try again.' };
  }
}

// Admin moderation API (requires Clerk admin session).
export async function fetchAdminReviews({ token, status = 'pending', signal } = {}) {
  const response = await fetch(`/api/store/admin/reviews?status=${encodeURIComponent(status)}`, {
    headers: authHeaders(token),
    signal,
  });
  const body = await readJson(response);
  if (!response.ok) {
    const err = new Error(body.error || 'Could not load reviews for moderation.');
    err.status = response.status;
    throw err;
  }
  return {
    reviews: Array.isArray(body.reviews) ? body.reviews : [],
    counts: body.counts || { pending: 0, approved: 0, rejected: 0 },
  };
}

export async function moderateAdminReview({ token, id, action, signal } = {}) {
  const response = await fetch('/api/store/admin/reviews', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...authHeaders(token),
    },
    body: JSON.stringify({ id, action }),
    signal,
  });
  const body = await readJson(response);
  if (!response.ok) {
    const err = new Error(body.error || 'Could not update review.');
    err.status = response.status;
    throw err;
  }
  return body;
}
