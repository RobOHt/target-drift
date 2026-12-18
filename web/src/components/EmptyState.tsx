import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export function EmptyState({
  icon = 'inbox',
  title,
  children,
  action,
  compact,
  testId,
}: {
  icon?: IconName;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  testId?: string;
}) {
  return (
    <div className={compact ? 'empty empty--compact' : 'empty'} data-testid={testId}>
      <div className="empty__icon">
        <Icon name={icon} size={compact ? 20 : 24} />
      </div>
      <h3 className="empty__title">{title}</h3>
      {children ? <div className="empty__body">{children}</div> : null}
      {action ? <div className="empty__action">{action}</div> : null}
    </div>
  );
}
