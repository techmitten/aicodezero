import { useEffect, useState } from 'react';
import { driveSync } from '../lib/googleDrive';

/** The Google Drive sync status (lib/googleDrive), kept current. */
export default function useDriveSyncStatus() {
  const [status, setStatus] = useState(driveSync.status);
  useEffect(() => driveSync.onStatus(setStatus), []);
  return status;
}
