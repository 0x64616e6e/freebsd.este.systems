# freebsd.este.systems

Long-form articles about FreeBSD on modern hardware, built with Astro and
served by a Cloudflare Worker as static assets.

## Develop

    corepack pnpm install
    corepack pnpm dev          # http://localhost:4321
    corepack pnpm build        # static site in dist/

Articles are Markdown files in `src/content/articles/`; the file name is the
URL slug (`/articles/<slug>/`). Frontmatter is defined in
`src/content.config.ts`. An article can be plain Markdown (the contents list
is built from its `##` headings) or HTML sections with an explicit `toc:` list,
like `s0ix-on-arrow-lake.md`, which uses the components in
`src/styles/article.css` (readout, concept cards, SVG figures, step timeline,
patch list, callouts, glossary).

## Deploy (Cloudflare Workers Builds from GitHub)

`wrangler.jsonc` serves `dist/` as Worker static assets, with `404.html` for
unknown paths. In the Cloudflare dashboard, connect the GitHub repository to a
Worker and use:

- Build command: `pnpm run build`
- Deploy command: `npx wrangler deploy`
- Custom domain: `freebsd.este.systems` (Worker → Settings → Domains & Routes)

The Worker name in `wrangler.jsonc` (`freebsd-este-systems`) must match the
Worker you create. `workerd` (wrangler's local runtime) has no FreeBSD build,
so its install script is disabled in `pnpm-workspace.yaml`; `wrangler deploy`
does not need it.
