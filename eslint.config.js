import tseslint from 'typescript-eslint';

import house from '../eslint-rules/config.js';

export default tseslint.config({ ignores: ['dist', 'node_modules', 'templates', '**/*.d.ts'] }, ...house.typescript({ rootDir: import.meta.dirname }), house.javascript(['*.js']));
