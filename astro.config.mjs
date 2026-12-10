import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://freebsd.este.systems',
  trailingSlash: 'always',
  markdown: {
    shikiConfig: {
      theme: 'github-dark-default',
      wrap: false,
    },
  },
});
