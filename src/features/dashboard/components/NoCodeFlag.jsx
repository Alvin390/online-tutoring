import { useFlag } from '@shared/config/FlagsContext';
import { mpesaCode } from '@utils/duplicates';

export const NO_CODE_WORDS = 'No M-Pesa code found in this message';

/**
 * 015Fixes / 04 (owner ruling 4): a payment message with no M-Pesa code is
 * allowed, but flagged where the teacher approves. A flag only: approving
 * still works. Shown with the one-use switch on (payments.oneUsePerMpesa).
 */
export default function NoCodeFlag({ text, className = 'small text-warning mt-1' }) {
  const on = useFlag('payments.oneUsePerMpesa');
  if (!on || !String(text ?? '').trim() || mpesaCode(text)) return null;
  return (
    <div className={className} data-testid="no-mpesa-code">
      <i className="bi bi-exclamation-triangle me-1" aria-hidden="true" />
      {NO_CODE_WORDS}
    </div>
  );
}
