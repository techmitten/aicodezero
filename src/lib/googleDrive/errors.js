// Thrown when Drive sync needs the user to sign in to Google again (no
// token, an expired one, or one Google no longer accepts). Sync pauses and
// shows Reconnect instead of failing.
export class DriveAuthRequired extends Error {
  constructor(message = 'Sign in to Google Drive again to keep syncing.') {
    super(message);
    this.name = 'DriveAuthRequired';
  }
}

export const isDriveAuthRequired = (err) => err?.name === 'DriveAuthRequired';

export class DriveApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
  }
}
