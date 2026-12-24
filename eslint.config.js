import {builtinModules} from 'node:module';
import js from '@eslint/js';
import globals from 'globals';
import importX from 'eslint-plugin-import-x';
import checkFile from 'eslint-plugin-check-file';

const KEBAB_FILE_NAME = '?(_)+([a-z0-9])*(-+([a-z0-9]))';
const BARE_BUILTINS = builtinModules
  .filter(name => !name.startsWith('node:'))
  .map(name => ({name, message: `Import it as "node:${name}".`}));
const HOST_PACKAGES = [
  'dockerode',
  'node:child_process',
  'node:fs',
  'node:fs/promises',
].map(name => ({name, message: 'A route leaves the host to an operation.'}));
const HOST_MODULES = [
  './src/features/tasks.js',
  './src/lib/coolify.js',
  './src/lib/docker.js',
  './src/lib/host-fs.js',
  './src/lib/settings.js',
  './src/lib/storage.js',
  './src/lib/tasks.js',
];
const SITE_MODULES = [
  './src/lib/operation-routes.js',
  './src/lib/resource-list-query.js',
];

export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/coverage/**',
      'test-results/**',
      'data/**',
      'public/**',
      '.reference/**',
      '.agents/**',
      '.claude/**',
    ],
  },
  js.configs.recommended,
  {
    plugins: {
      'import-x': importX,
      'check-file': checkFile,
    },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'no-unused-vars': ['error', {args: 'none', ignoreRestSiblings: true}],
      curly: ['error', 'all'],
      eqeqeq: ['error', 'always', {null: 'ignore'}],
      'no-var': 'error',
      'prefer-const': 'error',
      'one-var': ['error', 'never'],
      camelcase: ['error', {properties: 'never'}],
      'new-cap': ['error', {capIsNew: false}],
      'object-shorthand': ['error', 'always'],
      'prefer-template': 'error',
      'no-throw-literal': 'error',
      'prefer-rest-params': 'error',
      'prefer-spread': 'error',
      'no-array-constructor': 'error',
      'no-object-constructor': 'error',
      'check-file/filename-naming-convention': [
        'error',
        {'**/*.{js,mjs,cjs}': KEBAB_FILE_NAME},
        {ignoreMiddleExtensions: true},
      ],
      'no-restricted-imports': ['error', {paths: BARE_BUILTINS}],
      'import-x/order': [
        'error',
        {
          groups: [
            'builtin',
            'external',
            'internal',
            'parent',
            'sibling',
            'index',
          ],
          pathGroupsExcludedImportTypes: ['builtin'],
          'newlines-between': 'never',
        },
      ],
      'import-x/no-duplicates': 'error',
      'import-x/no-default-export': 'error',
      'import-x/no-cycle': 'error',
      'import-x/no-restricted-paths': [
        'error',
        {
          zones: [
            {
              target: ['./src'],
              from: ['./tests'],
              message: 'Shipped code never imports from a tests tree.',
            },
            {
              target: ['./src/routes'],
              from: ['./src/features/*/!(operations).js'],
              message: 'A route reaches a feature only through its operations.',
            },
            {
              target: ['./src/routes'],
              from: HOST_MODULES,
              message:
                'A route leaves settings, Docker and Coolify to an operation.',
            },
            {
              target: ['./src/features'],
              from: SITE_MODULES,
              message:
                'A feature knows nothing about forms, cookies or replies.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['tests/e2e/**'],
    languageOptions: {globals: {...globals.node, ...globals.browser}},
  },
  {
    files: ['src/routes/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {paths: [...BARE_BUILTINS, ...HOST_PACKAGES]},
      ],
    },
  },
  {
    files: ['src/**', 'scripts/**', 'tests/**'],
    ignores: ['src/routes/**'],
    rules: {
      'check-file/folder-naming-convention': ['error', {'**/*': 'KEBAB_CASE'}],
    },
  },
  {
    files: [
      'src/app.js',
      'src/plugins/**',
      'src/routes/**',
      '*.config.js',
      'tests/e2e/global-setup.js',
    ],
    rules: {'import-x/no-default-export': 'off'},
  },
];
