import React from 'react'

const navIcons = {
  shop: 'M4 8h16l-1 13H5L4 8Zm4 1V7a4 4 0 0 1 8 0v2',
  orders: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3Zm3 5h6m-6 4h6',
  wallet: 'M19 8V5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14v-4m0-9H5a2 2 0 0 1-2-2m13 5h5v6h-5a3 3 0 0 1 0-6Zm0 3h.01',
  trips: 'M3 5h12v13H3V5Zm12 5h3l3 4v4h-6M6 18a2 2 0 1 0 4 0m6 0a2 2 0 1 0 4 0',
  operations: 'M4 4h6v6H4zm10 0h6v6h-6zm0 10h6v6h-6zM4 14h6v6H4z',
  notifications: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0',
  account: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-12 14v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2',
  pin: 'M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Zm-8 2a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  lock: 'M6 11h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Zm2 0V7a4 4 0 1 1 8 0v4m-4 4v2',
  logout: 'M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4m5-12 4 4-4 4m-6-4h10'
}

export function NavIcon({ icon, className }) {
  return <svg className={className} aria-hidden="true" width="22" height="22" viewBox="0 0 24 24">
    <path d={navIcons[icon]} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

export function HeartIcon() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none">
    <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78Z"
      stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
  </svg>
}
