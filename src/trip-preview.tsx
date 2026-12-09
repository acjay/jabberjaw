/** The trip preview's entry point (trip.html, served at /trip): draws the page (TripPreview.tsx). */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { TripPreview } from './TripPreview.tsx';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TripPreview />
  </StrictMode>,
);
