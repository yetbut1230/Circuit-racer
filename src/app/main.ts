import { GameApp } from './gameApp';

const root = document.getElementById('app');
if (!root) {
  throw new Error('Missing #app root element');
}

const app = new GameApp(root);
app.start();
