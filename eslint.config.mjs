import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'flutter_app/**/*', 'functions/**/*']
  },
  firebaseRulesPlugin.configs['flat/recommended']
];
