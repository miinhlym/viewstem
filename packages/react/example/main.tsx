import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Dashboard } from './dashboard.js';

createRoot(document.querySelector('main')!).render(<StrictMode><Dashboard /></StrictMode>);
