import React from 'react';
import { getAvatarInitials } from '../utils/format';

export type AvatarCliStatus = 'ready' | 'needs_auth' | 'not_found' | 'checking' | 'disabled';

interface AgentAvatarProps {
  name: string;
  color?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  status?: AvatarCliStatus;
  showStatusDot?: boolean;
  isTyping?: boolean;
  isUser?: boolean;
  className?: string;
}

const SIZE_MAP: Record<NonNullable<AgentAvatarProps['size']>, { box: string; text: string; dot: string }> = {
  xs: { box: 'w-6 h-6 rounded-[4px]', text: 'text-[10px]', dot: 'w-2 h-2 -right-0.5 -bottom-0.5' },
  sm: { box: 'w-8 h-8 rounded-[5px]', text: 'text-xs', dot: 'w-2.5 h-2.5 -right-0.5 -bottom-0.5' },
  md: { box: 'w-9 h-9 rounded-[6px]', text: 'text-[13px]', dot: 'w-2.5 h-2.5 -right-0.5 -bottom-0.5' },
  lg: { box: 'w-11 h-11 rounded-[6px]', text: 'text-sm', dot: 'w-3 h-3 -right-0.5 -bottom-0.5' },
  xl: { box: 'w-14 h-14 rounded-[8px]', text: 'text-lg', dot: 'w-3.5 h-3.5 -right-0.5 -bottom-0.5' }
};

const STATUS_DOT_CLASS: Record<AvatarCliStatus, string> = {
  ready: 'bg-[#07C160]',
  needs_auth: 'bg-amber-400',
  not_found: 'bg-rose-500',
  checking: 'bg-sky-400 animate-pulse',
  disabled: 'bg-neutral-400'
};

export const STATUS_LABEL: Record<AvatarCliStatus, string> = {
  ready: '已就绪',
  needs_auth: '需登录/配置',
  not_found: '未找到 CLI',
  checking: '检测中',
  disabled: '已停用'
};

export const AgentAvatar: React.FC<AgentAvatarProps> = ({
  name,
  color = '#07C160',
  size = 'md',
  status,
  showStatusDot = false,
  isTyping = false,
  isUser = false,
  className = ''
}) => {
  const dims = SIZE_MAP[size];
  const initials = isUser ? '我' : getAvatarInitials(name);
  const bg = isUser ? '#07C160' : color || '#2563EB';
  const offline = status === 'not_found' || status === 'disabled';

  return (
    <div className={`relative inline-flex shrink-0 select-none ${className}`}>
      <div
        className={`${dims.box} flex items-center justify-center font-semibold text-white shadow-sm transition-all ${
          offline ? 'opacity-55 grayscale-[40%]' : ''
        } ${isTyping ? 'ring-2 ring-[#07C160] ring-offset-1 ring-offset-[var(--wx-chat-bg)]' : ''}`}
        style={{ backgroundColor: bg }}
        title={status ? `${name} (${STATUS_LABEL[status]})` : name}
      >
        <span className={`${dims.text} leading-none tracking-tight`}>{initials}</span>
      </div>
      {showStatusDot && status && (
        <span
          className={`absolute ${dims.dot} rounded-full border-[1.5px] border-[var(--wx-avatar-ring)] ${STATUS_DOT_CLASS[status]}`}
          title={STATUS_LABEL[status]}
        />
      )}
    </div>
  );
};
