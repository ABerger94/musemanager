// Flat ESLint config. Two worlds: the Electron/Node side (CommonJS .cjs) and the React UI (.jsx).
import js from '@eslint/js';
import globals from 'globals';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import prettier from 'eslint-config-prettier';

export default [
  { ignores: ['dist/**', 'release/**', 'node_modules/**', 'build/**'] },
  js.configs.recommended,

  // Electron main process + tests (Node, CommonJS)
  {
    // Several electron files inject functions into the browser page (via toString), so browser
    // globals are legitimate here alongside Node's.
    files: ['electron/**/*.cjs', 'e2e/**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node, ...globals.browser } },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-empty': ['warn', { allowEmptyCatch: true }],
    },
  },
  {
    files: ['*.mjs'],
    languageOptions: { sourceType: 'module', globals: { ...globals.node } },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-empty': ['warn', { allowEmptyCatch: true }],
    },
  },

  // Phone companion page (browser, plain script)
  {
    files: ['companion/**/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser, ...globals.serviceworker } },
    rules: { 'no-unused-vars': 'warn', 'no-empty': ['warn', { allowEmptyCatch: true }] },
  },

  // Node CLI tools (muse-memory, etc.)
  {
    files: ['bin/**/*.js', 'scripts/**/*.js'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node, fetch: 'readonly' } },
    rules: { 'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }], 'no-empty': ['warn', { allowEmptyCatch: true }] },
  },

  // React renderer
  {
    files: ['src/**/*.{js,jsx}'],
    languageOptions: { sourceType: 'module', ecmaVersion: 'latest', parserOptions: { ecmaFeatures: { jsx: true } }, globals: { ...globals.browser } },
    plugins: { react, 'react-hooks': reactHooks },
    settings: { react: { version: 'detect' } },
    rules: {
      ...react.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,
      'react/react-in-jsx-scope': 'off', // React 19 / automatic runtime
      'react/prop-types': 'off',
      'react/no-unescaped-entities': 'off', // apostrophes/quotes in UI copy render fine
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },

  {
    // Deliberate code: non-breaking spaces in UI copy; control chars in filename-sanitising regexes.
    rules: {
      'no-irregular-whitespace': ['error', { skipStrings: true, skipTemplates: true, skipComments: true, skipJSXText: true }],
      'no-control-regex': 'off',
    },
  },
  prettier, // turn off rules that conflict with Prettier
];
