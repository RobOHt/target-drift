import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export type CalloutTone = 'info' | 'warning' | 'danger' | 'neutral';

const ICON: Record<CalloutTone, IconName> = {
  info: 'info',
  warning: 'warning',
  danger: 'alert',
  neutral: 'info',
};

/** A boxed note: caveats, notices, errors. Icon plus title, so tone is never carried by color alone. */
export function Callout({
  tone = 'info',
  title,
  children,
  action,
  live,
}: {
  tone?: CalloutTone;
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
  /** announce changes (for messages that appear after an action) */
  live?: boolean;
}) {
  return (
    <div className={`callout callout--${tone}`} role={live ? (tone === 'danger' ? 'alert' : 'status') : 'note'}>
      <Icon name={ICON[tone]} size={18} className="callout__icon" />
      <div className="callout__content">
        {title ? <p className="callout__title">{title}</p> : null}
        {children ? <div className="callout__body">{children}</div> : null}
      </div>
      {action ? <div className="callout__action">{action}</div> : null}
    </div>
  );
}
