import './style.css';
import { Game } from './game';

function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

const canvas = document.getElementById('view') as HTMLCanvasElement;
const loading = document.getElementById('loading')!;

if (!webglAvailable()) {
  loading.innerHTML = '<p>This game needs WebGL, which this browser or device does not provide.</p>';
} else {
  // Let the loading text paint before the textures are generated.
  requestAnimationFrame(() =>
    setTimeout(() => {
      try {
        const game = new Game(canvas);
        // Development builds expose the game for debugging from the console.
        if (import.meta.env.DEV) (window as unknown as { __game: Game }).__game = game;
      } catch (err) {
        console.error(err);
        loading.innerHTML = '<p>Something went wrong while building the maze. Try reloading the page.</p>';
      }
    }, 30),
  );
}
