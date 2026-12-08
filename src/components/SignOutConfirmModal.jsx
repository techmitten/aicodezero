import { createPortal } from 'react-dom';
import { LogOut } from 'lucide-react';
import ConfirmModal from './ConfirmModal';
import { PRIMARY_BUTTON } from './SettingControls';

/**
 * Confirmation dialog shown before signing out of an account or service.
 */
export default function SignOutConfirmModal({
  open,
  title = 'Sign out?',
  description = 'You can sign back in at any time.',
  busy = false,
  zIndex = 90,
  onClose,
  onConfirm,
}) {
  if (!open) return null;
  return createPortal(
    <ConfirmModal
      title={title}
      onClose={onClose}
      onConfirm={onConfirm}
      confirmLabel="Sign out"
      busyLabel="Signing out…"
      busy={busy}
      confirmClass={PRIMARY_BUTTON}
      icon={LogOut}
      zIndex={zIndex}
    >
      <p className="text-sm text-slate-600">{description}</p>
    </ConfirmModal>,
    document.body,
  );
}
