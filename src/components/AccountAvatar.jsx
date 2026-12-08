import { useState } from 'react';
import { User } from 'lucide-react';

// Renders the signed-in Clerk user's avatar image, falling back to initials
// or a plain User icon if no image is available or if the image fails to load.
export default function AccountAvatar({
  imageUrl = '',
  initials = '',
  name = '',
  size = 24,
  className = '',
}) {
  const [failedUrl, setFailedUrl] = useState('');
  const showImage = Boolean(imageUrl) && failedUrl !== imageUrl;
  const dimension = `${size}px`;

  if (showImage) {
    return (
      <img
        src={imageUrl}
        alt={name ? `${name} avatar` : ''}
        width={size}
        height={size}
        onError={() => setFailedUrl(imageUrl)}
        // Google's photo host refuses some requests that carry a Referer.
        referrerPolicy="no-referrer"
        draggable={false}
        style={{ width: dimension, height: dimension }}
        className={`shrink-0 rounded-full object-cover ${className}`}
      />
    );
  }

  if (initials) {
    return (
      <span
        aria-hidden="true"
        style={{ width: dimension, height: dimension, fontSize: `${Math.max(10, Math.round(size * 0.42))}px` }}
        className={`inline-flex shrink-0 items-center justify-center rounded-full font-bold tracking-tight select-none ${className}`}
      >
        {initials}
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      style={{ width: dimension, height: dimension }}
      className={`inline-flex shrink-0 items-center justify-center rounded-full ${className}`}
    >
      <User size={Math.max(14, Math.round(size * 0.68))} aria-hidden="true" />
    </span>
  );
}
