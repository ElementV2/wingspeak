import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { Launcher } from './Launcher.tsx';
import { LAUNCHER_TOKEN, start } from './api.ts';
import { installOverlayScrollbars } from './scrollbars.ts';
import './styles.css';

start();
installOverlayScrollbars();

// An app, not a web page: no browser context menu, except where one may copy or paste text.
document.addEventListener('contextmenu', (e) => {
  const el = e.target as HTMLElement | null;
  if (!el?.closest('input, textarea, [contenteditable="true"], .selectable, .log')) e.preventDefault();
});
createRoot(document.getElementById('root')!).render(
  <StrictMode>{LAUNCHER_TOKEN ? <Launcher /> : <App />}</StrictMode>,
);
