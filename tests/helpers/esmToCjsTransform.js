'use strict';

const path = require('node:path');
const esbuild = require('esbuild');

const ESM_SANITIZER_DEPS_RE = /[\\/](?:htmlparser2|domelementtype|domhandler|domutils|dom-serializer|entities)[\\/].+\.(?:mjs|js)$/;

let cachedBabelTransformer = null;
function getBabelTransformer() {
  if (cachedBabelTransformer) return cachedBabelTransformer;
  const jestDir = path.dirname(require.resolve('jest'));
  const jestCoreDir = path.dirname(require.resolve('@jest/core', { paths: [jestDir] }));
  const jestConfigDir = path.dirname(require.resolve('jest-config', { paths: [jestCoreDir] }));
  const babelJest = require(require.resolve('babel-jest', { paths: [jestConfigDir] }));
  const createTransformer = babelJest.createTransformer || babelJest.default?.createTransformer;
  cachedBabelTransformer = createTransformer();
  return cachedBabelTransformer;
}

module.exports = {
  getCacheKey(sourceText, sourcePath, options) {
    if (ESM_SANITIZER_DEPS_RE.test(sourcePath)) {
      return `esbuild-cjs:${sourcePath}:${sourceText.length}`;
    }
    return getBabelTransformer().getCacheKey(sourceText, sourcePath, options);
  },
  process(sourceText, sourcePath, options) {
    if (ESM_SANITIZER_DEPS_RE.test(sourcePath)) {
      const { code } = esbuild.transformSync(sourceText, {
        loader: 'js',
        format: 'cjs',
        sourcefile: sourcePath,
        target: 'node22',
      });
      return { code };
    }
    return getBabelTransformer().process(sourceText, sourcePath, options);
  },
};
