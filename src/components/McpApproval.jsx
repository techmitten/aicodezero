import { useEffect, useRef, useSyncExternalStore } from 'react';
import Modal from './Modal';
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './SettingControls';
import { getMcpApproval, subscribeMcpApproval } from '../lib/mcp';

export default function McpApproval() {
  const approval = useSyncExternalStore(subscribeMcpApproval, getMcpApproval);
  const deny = useRef(null);
  useEffect(() => {
    if (!approval) return undefined;
    const previous = document.activeElement;
    deny.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [approval]);
  if (!approval) return null;

  return (
    <Modal zIndex={95} cardProps={{
      role: 'dialog',
      'aria-modal': true,
      'aria-labelledby': 'mcp-approval-title',
      onKeyDown: (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          approval.finish(false);
        }
        if (event.key === 'Tab') {
          const controls = [...event.currentTarget.querySelectorAll('button, [tabindex="0"]')];
          const first = controls[0];
          const last = controls.at(-1);
          if (event.shiftKey && event.target === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && event.target === last) {
            event.preventDefault();
            first.focus();
          }
        }
      },
    }}>
      <div className="flex max-h-[80dvh] flex-col gap-4 p-5">
        <div>
          <h2 id="mcp-approval-title" className="text-lg font-semibold text-slate-900">Allow MCP tool call?</h2>
          <p className="mt-1 break-words text-sm text-slate-600">
            AppBlips will send these arguments to <strong>{approval.tool}</strong> on <strong>{approval.server}</strong>.
            Your AI provider will receive the result.
          </p>
        </div>
        <pre tabIndex={0} className="min-h-0 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-100 p-3 text-xs text-slate-800">
          {JSON.stringify(approval.args, null, 2)}
        </pre>
        <div className="flex flex-wrap justify-end gap-2">
          {approval.onStop && <button type="button" className={`${SECONDARY_BUTTON} mr-auto`} onClick={approval.onStop}>Stop</button>}
          <button ref={deny} type="button" className={SECONDARY_BUTTON} onClick={() => approval.finish(false)}>Deny</button>
          <button type="button" className={PRIMARY_BUTTON} onClick={() => approval.finish(true)}>Allow once</button>
        </div>
      </div>
    </Modal>
  );
}
