import crypto from 'node:crypto';
import fs from 'node:fs';
import {availableParallelism} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import zlib from 'node:zlib';
import {storybookTest} from '@storybook/addon-vitest/vitest-plugin';
import tailwindcss from '@tailwindcss/vite';
import {tanstackRouter} from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import {playwright} from '@vitest/browser-playwright';
import {defineConfig} from 'vitest/config';

import type {PluginOption} from 'vite';

// The deployed app is served as static files from S3/CloudFront, where /api is
// same-origin (CloudFront forwards it to the API Gateway origin). Only the dev
// server needs a proxy.
//
// The target must be the CloudFront domain, not the API Gateway URL directly:
// CloudFront injects the X-API-Secret header the API origin expects
// (CloudFrontStack.java, apiBehavior).
//
// API_TARGET overrides it — `dev:compose` points it at the docker-compose nginx, which plays
// CloudFront's part and injects the secret itself (deployment-compose/nginx/nginx.conf).
const API_TARGET = process.env.API_TARGET ?? 'https://indigo-eln-dev.test.lifescience.opensource.epam.com';

// Playwright's bundled Chromium needs a set of system libraries that only
// `playwright install --with-deps` (i.e. root) can put in place. On a machine that already
// has Chromium installed natively, CHROMIUM_BIN points the browser tests at that binary
// instead and no root is needed — see the `test:stories:native` script.
const CHROMIUM_BIN = process.env.CHROMIUM_BIN;

// Both projects must declare the same `maxWorkers`: Vitest 4 refuses to run two projects that
// share a `sequence.groupOrder` (both default to 0) with different worker counts. The number is
// the browser project's — see the measurement note on its `maxWorkers` below — and the unit
// project simply follows it, since 4 jsdom workers are not the bottleneck there.
const MAX_WORKERS = Math.min(4, availableParallelism());

// The deployed app is served behind a Content-Security-Policy. `vite preview` serves the
// real production bundle, so pointing the same policy at it is the only way to find a
// violation before CloudFront does — the dev server cannot be used for this, because its
// HMR client needs inline scripts the production policy forbids.
//
// The policy is hash-based rather than nonce-based: the build emits no inline <script> or
// <style> at all, so `'self'` already covers everything and the hash lists below come out
// empty. They exist so that adding an inline snippet later keeps working instead of
// silently needing a nonce (and, with it, a Lambda@Edge to mint one per request).
//
// The build writes the assembled policy into the `policy` field of the file below, and the
// CDK stack reads that string verbatim to bake it into the CloudFront viewer-response
// function (CloudFrontStack.java, frontendResponseFunctionCode). So the policy `vite
// preview` enforces is the same string CloudFront sends — there is nowhere for the two to
// drift apart.
const CSP_HASHES_FILE = 'dist/csp-hashes.json';

// The Keycloak origin, when this build targets Keycloak (the docker-compose stack — see
// deployment-compose/docker-compose.yml). Keycloak is not proxied through nginx there, so the
// code-for-token exchange and every refresh are cross-origin fetches that `connect-src 'self'`
// would block, silently, since the request never reaches apiFetch.
//
// Read from the environment so the policy CloudFront serves never carries a localhost origin:
// the AWS pipeline sets no VITE_AUTH_PROVIDER and gets the Cognito-only string.
const KEYCLOAK_ORIGIN =
  process.env.VITE_AUTH_PROVIDER === 'keycloak' && process.env.VITE_KEYCLOAK_URL
    ? new URL(process.env.VITE_KEYCLOAK_URL).origin
    : undefined;

type CspHashes = { script: string[]; style: string[] };

function sha256(source: string): string {
  return `'sha256-${crypto.createHash('sha256').update(source, 'utf8').digest('base64')}'`;
}

function buildPolicy(hashes: CspHashes): string {
  return [
    "default-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
    // 'wasm-unsafe-eval', not 'unsafe-eval': Ketcher compiles the Indigo WASM module, which
    // is all this buys it. Without it the sketcher mounts but every structure operation dies
    // with `Aborted(CompileError: ...)`.
    ['script-src', "'self'", "'wasm-unsafe-eval'", ...hashes.script].join(' '),
    // The sha256 is the hash of the *empty string*. Emotion (ketcher-react's styling engine,
    // via MUI) is already in its production "speedy" mode: it inserts an empty <style> carrier
    // into <head> and then adds every rule through `CSSStyleSheet.insertRule`, which CSP does
    // not police at all. Only the empty carrier is checked, so this one stable hash admits it —
    // and without it the element is blocked, `tag.sheet` is null, and emotion's `insert` swallows
    // the resulting throw in an empty catch, losing every rule silently (Ketcher renders
    // unstyled). This replaces what would otherwise have to be `style-src 'unsafe-inline'`.
    ['style-src', "'self'", "'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='", ...hashes.style].join(' '),
    // ['style-src-attr', "'self'", "'unsafe-inline'"].join(' '),
    // /api and /config.json are same-origin; the identity provider is the only cross-origin call.
    ['connect-src', "'self'", 'https://cognito-idp.us-east-1.amazonaws.com', ...(KEYCLOAK_ORIGIN ? [KEYCLOAK_ORIGIN] : [])].join(
      ' ',
    ),
    // Open Sans ships in the bundle via @fontsource, so no font CDN is needed.
    "font-src 'self'",
    "worker-src 'self'",
    "media-src 'self' data:",
    "img-src 'self' blob: data:",
  ].join('; ');
}

/** Hashes every inline <script> and <style> the build put in index.html. */
function cspHashes(): PluginOption {
  return {
    name: 'csp-hashes',
    apply: 'build',
    closeBundle() {
      const html = fs.readFileSync('dist/index.html', 'utf8');
      const hashesOf = (pattern: RegExp) => [...html.matchAll(pattern)].map((match) => sha256(match[1]));
      const hashes: CspHashes = {
        script: hashesOf(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g),
        style: hashesOf(/<style[^>]*>([\s\S]*?)<\/style>/g),
      };
      fs.writeFileSync(CSP_HASHES_FILE, JSON.stringify({ ...hashes, policy: buildPolicy(hashes) }, null, 2));
    },
  };
}

/**
 * Writes a Brotli copy of each .wasm (Ketcher's Indigo, ~12 MB) to `precompressed/assets/` under the
 * same name, which CloudFrontStack.java uploads with `Content-Encoding: br`. CloudFront compresses
 * nothing over 10 MB, so without this the file would be served at full size. It lives inside the
 * output directory because CodeBuild hands the deploy only `dist/`.
 *
 * Quality 10: 2.7 MB in ~9 s. Quality 11 saves another 90 KB for ~17 s; 9 is 2.9 MB in ~1 s.
 */
function precompressWasm(): PluginOption {
  let outDir = 'dist';
  return {
    name: 'precompress-wasm',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const assets = path.join(outDir, 'assets');
      const wasm = fs.existsSync(assets) ? fs.readdirSync(assets).filter((name) => name.endsWith('.wasm')) : [];
      if (wasm.length === 0) return;
      const target = path.join(outDir, 'precompressed', 'assets');
      fs.mkdirSync(target, {recursive: true});
      for (const name of wasm) {
        const bytes = fs.readFileSync(path.join(assets, name));
        const compressed = zlib.brotliCompressSync(bytes, {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 10,
            [zlib.constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
          },
        });
        fs.writeFileSync(path.join(target, name), compressed);
      }
    },
  };
}

type NoticePackage = {
  name: string;
  version: string;
  license: string;
  author?: string;
  homepage?: string;
  dir: string;
};

const LICENSE_FILE = /^(licen[cs]e|copying|notice)/i;

/** The package a bundled file belongs to: the nearest package.json with a name and a version. */
function packageOf(file: string): NoticePackage | undefined {
  const id = file.replace(/^\0/, '').split('?')[0];
  // Rollup ids use `/` on every platform, Windows included.
  if (!/[\\/]node_modules[\\/]/.test(id)) return undefined;
  for (let dir = path.dirname(path.resolve(id)); path.basename(dir) !== 'node_modules'; dir = path.dirname(dir)) {
    const manifest = path.join(dir, 'package.json');
    if (!fs.existsSync(manifest)) continue;
    // Nested package.json files (e.g. dist/esm/package.json holding only "type") are not the package.
    const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    if (!pkg.name || !pkg.version) continue;
    const license =
      typeof pkg.license === 'string'
        ? pkg.license
        : (pkg.license?.type ?? pkg.licenses?.map((l: { type: string }) => l.type).join(' OR ') ?? 'UNKNOWN');
    const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name;
    return { name: pkg.name, version: pkg.version, license, author, homepage: pkg.homepage, dir };
  }
  return undefined;
}

/**
 * Emits THIRD-PARTY-NOTICES.txt: every npm package with code or assets in the bundle, with the
 * license and notice files it ships. The bundle is distributed (Docker image, S3/CloudFront), so
 * its notices travel with it. Built from what Rollup actually bundled rather than from the
 * dependency list: that catches packages pulled in by resolution alone (`paper`'s optional
 * `require('acorn')` resolves to a copy no production dependency declares) and leaves out
 * declared dependencies that never reach the bundle.
 */
function thirdPartyNotices(): PluginOption {
  return {
    name: 'third-party-notices',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = Object.values(bundle).flatMap((output) =>
        output.type === 'chunk' ? output.moduleIds : output.originalFileNames,
      );
      const packages = new Map<string, NoticePackage>();
      for (const file of files) {
        const pkg = packageOf(file);
        if (pkg) packages.set(`${pkg.name}@${pkg.version}`, pkg);
      }
      const sections = [...packages.values()]
        .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
        .map((pkg) => {
          const header = [
            `${pkg.name}@${pkg.version}`,
            `License: ${pkg.license}`,
            pkg.author && `Author: ${pkg.author}`,
            pkg.homepage && `Homepage: ${pkg.homepage}`,
          ].filter(Boolean);
          const texts = fs
            .readdirSync(pkg.dir, { withFileTypes: true })
            .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
            .map((entry) => entry.name)
            .sort()
            .map((file) => `--- ${file}\n\n${fs.readFileSync(path.join(pkg.dir, file), 'utf8').trim()}`);
          return [...header, '', ...texts].join('\n').trim();
        });
      const intro = [
        'Third-party software in the Indigo ELN web application',
        '======================================================',
        '',
        `The application bundle includes the ${packages.size} packages listed below, with the license`,
        'and notice files each of them ships. Where a package ships no license file, the standard text',
        'of its license appears with another package under the same license in this file.',
        '',
        'The Docker image serves this bundle from the unmodified nginx:alpine base image, whose packages',
        'carry their own licenses; their source code is available from',
        'https://gitlab.alpinelinux.org/alpine/aports and https://github.com/nginx/docker-nginx.',
      ].join('\n');
      this.emitFile({
        type: 'asset',
        fileName: 'THIRD-PARTY-NOTICES.txt',
        source: [intro, ...sections].join(`\n\n${'-'.repeat(80)}\n\n`) + '\n',
      });
    },
  };
}

// Read once at startup: `vite preview` runs after the build, so the file is already there.
// A rebuild while preview is running will not refresh this — restart preview.
function contentSecurityPolicy(): string {
  return fs.existsSync(CSP_HASHES_FILE)
    ? JSON.parse(fs.readFileSync(CSP_HASHES_FILE, 'utf8')).policy
    : buildPolicy({ script: [], style: [] });
}

export default defineConfig({
  plugins: [
    tanstackRouter({
      target: 'react',
      autoCodeSplitting: true,
      // Colocated test files live in src/routes/ but are not routes.
      routeFileIgnorePattern: '\\.(test|stories)\\.',
    }),
    react(),
    tailwindcss(),
    cspHashes(),
    precompressWasm(),
    thirdPartyNotices(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  // Ketcher's bundles were built for webpack and reference the bare `global`.
  define: {
    global: 'globalThis',
  },
  // Ketcher's Indigo worker is a module worker that finds its .wasm through `import.meta.url`,
  // which the default `iife` worker format cannot carry.
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: API_TARGET,
        changeOrigin: true,
        secure: false,
      },
      // The deployed environment's Cognito pool (CloudFrontStack.java writes it), so the dev
      // server always signs in against the same environment it sends /api to.
      '/config.json': {
        target: API_TARGET,
        changeOrigin: true,
        secure: false,
      },
    },
  },
  preview: {
    port: 4173,
    headers: {
      'Content-Security-Policy': contentSecurityPolicy(),
    },
    proxy: {
      '/api': {
        target: API_TARGET,
        changeOrigin: true,
        secure: false,
      },
      // The deployed environment's Cognito pool (CloudFrontStack.java writes it), so the dev
      // server always signs in against the same environment it sends /api to.
      '/config.json': {
        target: API_TARGET,
        changeOrigin: true,
        secure: false,
      },
    },
  },
  test: {
    // Off unless `--coverage` is passed, as the CodeBuild job does to feed SonarQube
    // (sonar-project.properties reads coverage/lcov.info). `include` makes files no test
    // imports count as uncovered instead of being left out of the report.
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'lcov'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/routeTree.gen.ts', 'src/**/*.test.{ts,tsx}', 'src/**/*.stories.tsx', 'src/mocks/**', 'src/test-setup.ts'],
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          maxWorkers: MAX_WORKERS,
          environment: 'jsdom',
          globals: true,
          setupFiles: ['./src/test-setup.ts'],
          include: ['src/**/*.test.{ts,tsx}'],
        },
      },
      {
        // Every story runs as a smoke test in real Chromium, with the a11y addon
        // configured in .storybook/preview.tsx failing the test on violations.
        extends: true,
        plugins: [storybookTest({ configDir: '.storybook' })],
        test: {
          name: 'storybook',
          // One page per worker, all in a single Chromium. Left to itself Vitest opens one
          // per core — 14 on a 16-core machine — and those pages then contend for the one
          // browser process they share. Measured on this suite (78 files, 417 tests), the
          // default buys nothing for that: wall clock 58-74s at 14 workers against 54-67s
          // at 4, while cumulative test time goes 190-234s against 75-95s and setup
          // 326-470s against 94-115s. So ~3x the CPU burned for no wall-clock gain, and
          // the tail of that contention landed on whichever story was waiting out a
          // service-worker round trip. Four is still ~2x faster than serial (112s).
          //
          // Machine-dependent, obviously — but the ceiling is the shared browser process,
          // not the core count, so raise this only alongside a measurement.
          maxWorkers: MAX_WORKERS,
          // Storybook 10.3+ can provision preview annotations itself, but only
          // a project setup file gets scanned for dep pre-bundling — without one
          // the CJS deps behind @testing-library/dom fail to import in the browser.
          setupFiles: ['.storybook/vitest.setup.ts'],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(CHROMIUM_BIN ? { launchOptions: { executablePath: CHROMIUM_BIN } } : {}),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
});
