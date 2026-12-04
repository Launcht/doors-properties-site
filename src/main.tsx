
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './index.css'

// Remove dark mode class addition
const rootEl = document.getElementById("root")!;
// Speed (04/12/2026). The served page already carries the prerendered hero, which plays
// its fade-in on first paint. createRoot then redraws the whole app, and the hero's
// fade-in started again from invisible, so on a phone the opening text was not counted
// as shown until ~7.6 s (Lighthouse, applied throttling). When prerendered markup is
// present, the redraw skips the hero intro it has already played. No prerender (dev,
// private routes): the intro plays as before.
if (rootEl.childElementCount > 0) document.documentElement.classList.add("intro-played");
createRoot(rootEl).render(<App />);
