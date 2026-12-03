// 画面の下のタブバー(ホーム・お知らせ・設定)。
import React from 'react';
import { t } from '../lib/ui/text';

import homeIcon from '../assets/images/icons/home.svg';
import calendarIcon from '../assets/images/icons/calendar.svg';
import classIcon from '../assets/images/icons/message-square.svg';
import settingsIcon from '../assets/images/icons/settings.svg';
import homeActiveIcon from '../assets/images/icons/home-active.svg';
import calendarActiveIcon from '../assets/images/icons/calendar-active.svg';
import classActiveIcon from '../assets/images/icons/message-square-active.svg';
import settingsActiveIcon from '../assets/images/icons/settings-active.svg';

export const TABS = [
  { id: 'home', label: t('nav.home'), icon: homeIcon, activeIcon: homeActiveIcon },
  { id: 'calendar', label: t('nav.calendar'), icon: calendarIcon, activeIcon: calendarActiveIcon },
  { id: 'class', label: t('nav.class'), icon: classIcon, activeIcon: classActiveIcon },
  { id: 'settings', label: t('nav.settings'), icon: settingsIcon, activeIcon: settingsActiveIcon },
];

// 画面の下のタブバー。押したタブの扱いは、使う側(onSelect)で決める(省略すると、押しても何も起きない)。
export default function BottomNav({ active, onSelect }) {
  return (
    <nav
      style={{
        flexShrink: 0,
        padding: '0 1.143em env(safe-area-inset-bottom)',
        height: 'calc(4.571em + env(safe-area-inset-bottom))',
        background: 'var(--surface)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        width: '100%',
        boxSizing: 'border-box',
      }}
    >
      {TABS.map((tab) => {
        const isActive = active === tab.id;
        return (
          <div
            key={tab.id}
            onClick={onSelect ? () => onSelect(tab.id) : undefined}
            data-tour={tab.id === 'settings' ? 'nav-settings' : undefined}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.214em',
              width: '5.714em',
              cursor: 'pointer',
              padding: '0.4em 0',
              userSelect: 'none',
              WebkitUserSelect: 'none',
              touchAction: 'manipulation',
            }}
          >
            <img
              draggable={false}
              style={{ width: '1.5em', height: '1.5em', opacity: isActive ? 1 : 0.45 }}
              className={isActive ? 'icon-active' : 'icon-ink'}
              src={isActive ? tab.activeIcon : tab.icon}
              alt={tab.id}
            />
            <div style={{ color: isActive ? 'var(--text-strong)' : 'var(--text-muted)', fontSize: '0.786em', fontWeight: '600' }}>
              {tab.label}
            </div>
          </div>
        );
      })}
    </nav>
  );
}
