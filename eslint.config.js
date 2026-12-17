import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  // .claude/: las carpetas de trabajo de otras sesiones (copias del repo con su propio node_modules).
  { ignores: ['dist', 'dev-dist', 'coverage', 'node_modules', '.claude/**'] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  reactHooks.configs.flat.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['eslint.config.js'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  {
    // new Date(x) y Date.parse dependen de la zona horaria del dispositivo: las fechas se
    // manejan como strings YYYY-MM-DD en src/domain/dates.ts. `new Date()` (ahora) sí se permite.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/domain/dates.ts', 'src/**/*.test.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Date'][arguments.length>0]",
          message: 'Usá src/domain/dates.ts: new Date(x) depende de la zona horaria.',
        },
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='parse']",
          message: 'Usá src/domain/dates.ts: Date.parse depende de la zona horaria.',
        },
      ],
    },
  },
  {
    files: ['**/*.{js,mjs}'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', Buffer: 'readonly' } },
  },
);
