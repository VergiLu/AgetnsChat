import React from 'react';
import { getAvatarInitials } from '../utils/format';

export interface GroupAvatarMember {
  id: string;
  name: string;
  color?: string;
}

interface GroupAvatarProps {
  members: GroupAvatarMember[];
  size?: number;
  className?: string;
}

/**
 * Authentic WeChat Desktop composite 1-to-9 grid group avatar.
 * Renders a rounded square tile container with neatly packed mini member tiles.
 */
export const GroupAvatar: React.FC<GroupAvatarProps> = ({
  members,
  size = 42,
  className = ''
}) => {
  const items = members.slice(0, 9);
  const count = items.length;

  if (count === 0) {
    return (
      <div
        className={`flex shrink-0 items-center justify-center rounded-[6px] bg-[var(--wx-group-avatar-bg)] text-xs font-semibold text-[var(--wx-text-muted)] select-none ${className}`}
        style={{ width: size, height: size }}
      >
        群
      </div>
    );
  }

  if (count === 1) {
    const m = items[0];
    return (
      <div
        className={`flex shrink-0 items-center justify-center rounded-[6px] font-semibold text-white select-none ${className}`}
        style={{
          width: size,
          height: size,
          backgroundColor: m.color || '#07C160',
          fontSize: Math.round(size * 0.36)
        }}
      >
        {getAvatarInitials(m.name)}
      </div>
    );
  }

  // Split into authentic WeChat rows
  const is3x3 = count >= 5;
  const cols = is3x3 ? 3 : 2;
  const padding = 2;
  const gap = 2;
  const cellSize = Math.floor((size - padding * 2 - gap * (cols - 1)) / cols);
  const fontSize = Math.max(7, Math.floor(cellSize * 0.48));

  const rows: GroupAvatarMember[][] = [];
  if (count === 2) {
    rows.push(items);
  } else if (count === 3) {
    rows.push([items[0]], [items[1], items[2]]);
  } else if (count === 4) {
    rows.push([items[0], items[1]], [items[2], items[3]]);
  } else {
    const firstRowCount = count % 3 === 0 ? 3 : count % 3;
    rows.push(items.slice(0, firstRowCount));
    for (let i = firstRowCount; i < count; i += 3) {
      rows.push(items.slice(i, i + 3));
    }
  }

  return (
    <div
      className={`flex shrink-0 flex-col items-center justify-center rounded-[6px] bg-[var(--wx-group-avatar-bg)] select-none overflow-hidden ${className}`}
      style={{ width: size, height: size, padding, gap }}
    >
      {rows.map((row, rIdx) => (
        <div key={rIdx} className="flex items-center justify-center" style={{ gap }}>
          {row.map((member) => (
            <div
              key={member.id}
              className="flex items-center justify-center rounded-[2px] font-semibold text-white leading-none"
              style={{
                width: cellSize,
                height: cellSize,
                backgroundColor: member.color || '#3B82F6',
                fontSize
              }}
            >
              {getAvatarInitials(member.name)}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
};
