import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './index.css';

// Files dropped anywhere but the broadcast box are ignored (instead of the window trying to open them).
for (const type of ['dragover', 'drop']) document.addEventListener(type, (e) => e.preventDefault());

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
