import { GameApp } from './gameApp';

let lastAppliedVh = 0;

function syncAppViewportHeight(): void {
  if (typeof window === 'undefined') return;
  const vh = Math.round(window.visualViewport?.height ?? window.innerHeight);
  if (vh > 0) {
    document.documentElement.style.setProperty('--vh', `${vh}px`);
    document.documentElement.style.setProperty('--app-vh', `${vh}px`);
    if (lastAppliedVh !== 0 && lastAppliedVh !== vh) {
      lastAppliedVh = vh;
      window.dispatchEvent(new Event('resize'));
    } else {
      lastAppliedVh = vh;
    }
  }
}

syncAppViewportHeight();
if (typeof window !== 'undefined') {
  const onViewportChange = (): void => {
    syncAppViewportHeight();
  };
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('orientationchange', onViewportChange);
  window.visualViewport?.addEventListener('resize', onViewportChange);
  window.visualViewport?.addEventListener('scroll', onViewportChange);
}

const root = document.getElementById('app');
if (!root) {
  throw new Error('Missing #app root element');
}

const app = new GameApp(root);
app.start();
