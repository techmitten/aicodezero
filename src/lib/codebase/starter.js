import { slugifyName } from '../helpers.js';
import { REACT_VERSION } from '../jsxCompile.js';
import { inspectProject } from './import.js';

export function createCodebaseStarter(name) {
  const files = {
    'package.json': JSON.stringify({
      name: slugifyName(name) || 'my-app',
      private: true,
      version: '0.0.0',
      type: 'module',
      scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' },
      dependencies: { react: `^${REACT_VERSION}`, 'react-dom': `^${REACT_VERSION}` },
      devDependencies: { '@vitejs/plugin-react': '^6.0.1', vite: '^8.0.1' },
    }, null, 2) + '\n',
    'vite.config.js': `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({ plugins: [react()] });
`,
    'index.html': `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>My App</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.jsx"></script>
  </body>
</html>
`,
    'src/main.jsx': `import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './index.css';

createRoot(document.getElementById('root')).render(<App />);
`,
    'src/App.jsx': `export default function App() {
  return <main><h1>My App</h1></main>;
}
`,
    'src/index.css': `*, *::before, *::after {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: system-ui, sans-serif;
}
`,
  };
  const { meta } = inspectProject(files);
  return { files, meta };
}
