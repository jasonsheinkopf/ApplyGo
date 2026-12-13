// Bundle the ApplyGo function sources (neon/functions/src/) into Neon Functions (Node.js 24).
//
// The handlers in src/ are written in the Deno style (Deno.env / Deno.serve, `npm:` imports)
// and import the database module ../../runtime-db.mjs directly. The bundler
//   - maps Deno `npm:<name>@<version>` specifiers to the same package in neon/package.json
//     and refuses to build when the pinned versions differ;
//   - prefixes the deno-shim (Deno.env / Deno.serve) through each entry's first import.
// Output: <out>/<slug>/index.mjs, a self-contained ESM file ready to zip and deploy.
import {build} from 'esbuild';
import {readFileSync, mkdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const neonRoot = resolve(here, '..');

// Neon slugs match ^[a-z0-9]{1,20}$ and are immutable after the first deploy.
export const FUNCTIONS = {
  applygomcp: {source: 'applygo-mcp', name: 'ApplyGo MCP'},
  dashboardapi: {source: 'applygo-dashboard-api', name: 'ApplyGo dashboard API'},
  githubrelay: {source: 'applygo-github-relay', name: 'ApplyGo GitHub relay'},
  atshydrator: {source: 'career-ats-hydrator', name: 'ApplyGo ATS hydrator'},
};

// esbuild's documented banner for Neon Functions: restores require/__filename/__dirname
// for bundled CommonJS dependencies.
const BANNER = "import{createRequire as ___cr}from'module';import{fileURLToPath as ___f}from'url';import{dirname as ___d}from'path';const require=___cr(import.meta.url);const __filename=___f(import.meta.url);const __dirname=___d(__filename);";

const pinned = JSON.parse(readFileSync(join(neonRoot, 'package.json'), 'utf8')).dependencies || {};

function applygoNeonPlugin(aliases) {
  return {
    name: 'applygo-neon',
    setup(b) {
      b.onResolve({filter: /^npm:/}, async (args) => {
        const match = args.path.match(/^npm:((?:@[^/@]+\/)?[^/@]+)@([^/]+)(\/.*)?$/);
        if (!match) return {errors: [{text: `unpinned npm specifier ${args.path}`}]};
        const [, name, version, subpath = ''] = match;
        if (pinned[name] !== version)
          return {errors: [{text: `${args.path} does not match neon/package.json (${name}@${pinned[name] || 'missing'})`}]};
        return b.resolve(name + subpath, {kind: args.kind, resolveDir: neonRoot});
      });
      for (const [name, path] of Object.entries(aliases))
        b.onResolve({filter: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`)}, () => ({path}));
    },
  };
}

// `aliases` replaces bare packages (tests swap postgres for an in-memory fake).
export async function buildFunction(slug, out, {aliases = {}} = {}) {
  if (!FUNCTIONS[slug]) throw new Error(`unknown function ${slug}`);
  return bundle(join(here, 'entries', `${slug}.mjs`), join(out, slug, 'index.mjs'), aliases);
}

// Same bundling for any shared module (tests compare the Node bundle with the shared source).
export async function bundle(entry, outfile, aliases = {}) {
  mkdirSync(dirname(outfile), {recursive: true});
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    banner: {js: BANNER},
    nodePaths: [join(neonRoot, 'node_modules')],
    plugins: [applygoNeonPlugin(aliases)],
    logLevel: 'warning',
    legalComments: 'none',
  });
  return outfile;
}

export async function buildAll(out = join(neonRoot, '.functions'), options = {}) {
  const files = {};
  for (const slug of Object.keys(FUNCTIONS)) files[slug] = await buildFunction(slug, out, options);
  return files;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const slugs = process.argv.slice(2);
  const out = join(neonRoot, '.functions');
  for (const slug of slugs.length ? slugs : Object.keys(FUNCTIONS)) console.log(await buildFunction(slug, out));
}
