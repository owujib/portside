// Product name and colours from branding.json (injected at build time by client/vite.config.js).
/* global __BRAND__ */
export const BRAND = typeof __BRAND__ !== 'undefined' ? __BRAND__ : { productName: 'Dispatch', accentColor: '#ff6c37', accentHoverColor: '#e05320' };
export const NAME = BRAND.productName;
