import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
// The theme first (every colour, size and the Nunito font kept in the repository), then the shared styles.
import './theme/tokens.css';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('index.html has no element with id "root"');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
