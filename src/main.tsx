import React from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import './styles/tokens.css';
import './styles/landing.css';
import './styles/signin.css';
import './styles/mail.css';
import './styles/profile.css';
import './styles/settings-extras.css';
import './styles/views.css';
import './styles/icloud.css';
import './styles/icloud-extras.css';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
