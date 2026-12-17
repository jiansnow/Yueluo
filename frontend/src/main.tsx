import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { initTheme } from './store/theme';
import './styles.css';
import './library.css';
import './workspace.css';
import './themes.css';

initTheme();

const el = document.getElementById('root');
if (!el) throw new Error('#root not found');
createRoot(el).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
