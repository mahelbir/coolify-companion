export const MAIN_NAV = Object.freeze([
  {label: 'Updates', icon: 'server-update', href: '/updates'},
  {label: 'Backups', icon: 'database', href: '/backups'},
  {label: 'Firewall', icon: 'shield-alert', href: '/firewall'},
]);

export const SETTINGS_NAV = Object.freeze({
  label: 'Settings',
  icon: 'settings',
  href: '/settings',
});

function isActivePath(currentPath, href) {
  return currentPath === href || currentPath.startsWith(`${href}/`);
}

export function buildNav(currentPath) {
  const mark = item => ({
    ...item,
    isActive: isActivePath(currentPath, item.href),
  });
  return {main: MAIN_NAV.map(mark), settings: mark(SETTINGS_NAV)};
}
