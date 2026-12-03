// 「すべて・未読・既読…」の絞り込みボタンの行。
import React from 'react';
import tagFilters from '../../data/tagFilters.json';
import { shaded } from '../../lib/ui/courseTheme';

export default function TagChips({ activeFilter, setActiveFilter }) {
  return (
    <div data-tour="tags" className="no-scrollbar" style={{ padding: '0.571em 1.714em', display: 'flex', gap: '0.571em', overflowX: 'auto' }}>
      {tagFilters.map((filter) => {
        const isActive = activeFilter === filter.id;
        return (
          <div
            key={filter.id}
            onClick={() => setActiveFilter(filter.id)}
            style={{
              padding: '0.5em 0.929em',
              borderRadius: '0.571em',
              flexShrink: 0,
              cursor: 'pointer',
              backgroundImage: 'none',
              backgroundColor: isActive ? 'var(--accent)' : 'var(--surface)', // 選択中はアクセント色(Apple の Action Blue)の単色
              outline: isActive ? 'none' : '1px var(--line) solid',
              outlineOffset: '-1px',
              color: isActive ? 'var(--on-accent)' : 'var(--text-muted)',
              fontSize: '0.929em',
              fontWeight: isActive ? '700' : '400',
              whiteSpace: 'nowrap',
              boxSizing: 'border-box',
              userSelect: 'none',
              WebkitUserSelect: 'none',
              touchAction: 'manipulation'
            }}
          >
            {filter.label}
          </div>
        );
      })}
    </div>
  );
}
