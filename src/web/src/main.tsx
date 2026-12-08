import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { Launcher } from './Launcher.tsx';
import { LAUNCHER_TOKEN, start } from './api.ts';
import './styles.css';

start();
createRoot(document.getElementById('root')!).render(
  <StrictMode>{LAUNCHER_TOKEN ? <Launcher /> : <App />}</StrictMode>,
);
