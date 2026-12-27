/** Line icons on a 24-unit grid. */
const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const ICONS = {
  camera: svg('<path d="M4 8.5h3l1.6-2.3h6.8L17 8.5h3v10H4z"/><circle cx="12" cy="13.2" r="3.3"/>'),
  soundOn: svg('<path d="M4 9.5v5h3.4L12 18.5v-13L7.4 9.5z"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18 6.8a7.4 7.4 0 0 1 0 10.4"/>'),
  soundOff: svg('<path d="M4 9.5v5h3.4L12 18.5v-13L7.4 9.5z"/><path d="M16 9.8l4.4 4.4M20.4 9.8L16 14.2"/>'),
  keys: svg('<rect x="3" y="6.5" width="18" height="11" rx="2.2"/><path d="M7 10.2h.01M10.3 10.2h.01M13.7 10.2h.01M17 10.2h.01M8.5 14h7"/>'),
  menu: svg('<path d="M5 7.5h14M5 12h14M5 16.5h9"/>'),
  bell: svg('<path d="M6.5 16V11a5.5 5.5 0 0 1 11 0v5l1.4 1.8H5.1z"/><path d="M10.2 20.2a2 2 0 0 0 3.6 0"/>'),
  doors: svg('<path d="M4.5 4.5h15v15h-15zM12 4.5v15"/><path d="M9.2 9.6L6.8 12l2.4 2.4M14.8 9.6l2.4 2.4-2.4 2.4"/>'),
  stop: svg('<path d="M8.3 3.8h7.4l4.5 4.5v7.4l-4.5 4.5H8.3l-4.5-4.5V8.3z"/><path d="M8.5 12h7"/>'),
};
