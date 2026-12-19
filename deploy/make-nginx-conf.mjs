// Writes the nginx settings from the list of API addresses in web/vite.config.ts, so the two never drift apart.
// A page the browser opens (it asks for HTML, the address has no file ending) gets the app; everything else on an API
// address goes to the server: the same rule as the development server.
import { readFileSync, writeFileSync } from 'node:fs';
/* global URL, console */

const cfg = readFileSync(new URL('../web/vite.config.ts', import.meta.url), 'utf8');
const list = /const apiPaths = \[(.*?)\];/s.exec(cfg)?.[1];
if (!list) throw new Error('apiPaths not found in web/vite.config.ts');
const paths = [...list.matchAll(/'\/([^']+)'/g)].map((m) => m[1]);
if (paths.length < 20) throw new Error(`Only ${paths.length} API paths found: check make-nginx-conf.mjs`);

writeFileSync(
  new URL('./nginx.generated.conf', import.meta.url),
  `map "$http_accept:$uri" $wants_page {
  default 0;
  "~*text/html.*:(?!.*\\.[a-z0-9]+$)" 1;
}
server {
  listen 80;
  root /usr/share/nginx/html;
  client_max_body_size 12m;
  location ~ ^/(${paths.join('|')})(/|$) {
    error_page 418 = @app;
    if ($wants_page) { return 418; }
    proxy_pass http://api:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
    proxy_read_timeout 120s;
  }
  location @app { try_files /index.html =404; add_header Cache-Control "no-cache"; }
  location /assets/ { add_header Cache-Control "public, max-age=31536000, immutable"; }
  location / { try_files $uri /index.html; add_header Cache-Control "no-cache"; }
}
`,
);
console.log(`nginx: ${paths.length} API addresses`);
