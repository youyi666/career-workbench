import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/base.css';
import { ToastProvider } from './components/Toast';
import JobsPage from './features/jobs/JobsPage';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <div className="cw-shell is-paper">
        <JobsPage />
      </div>
    </ToastProvider>
  </StrictMode>,
);
