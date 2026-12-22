/**
 * @jest-environment node
 *
 * 2026-12-22 运行依赖边界回归:
 * - Playwright 仅可出现在 devDependencies, 生产 Next 服务不依赖它;
 * - pbRun Garmin 取数脚本只用 Node 原生 CDP, 不引入 Playwright;
 * - 本地 E2E 引擎是显式按需安装, test:e2e/test:unit/test:ci 不得偷偷下载浏览器。
 * 不检查宿主机是否已装浏览器: 测试判据必须与环境无关。
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));

function jsFiles(dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return jsFiles(rel);
    return /\.(c?js|mjs)$/.test(entry.name) ? [rel] : [];
  });
}

describe('pbRun 浏览器运行边界', () => {
  test('Playwright 只在 devDependencies 且与锁文件版本对齐', () => {
    expect(pkg.dependencies).not.toHaveProperty('playwright');
    expect(pkg.dependencies).not.toHaveProperty('playwright-core');
    expect(pkg.dependencies).not.toHaveProperty('@playwright/test');
    expect(pkg.devDependencies.playwright).toBe('1.62.0');
    expect(pkg.devDependencies['@playwright/test']).toBe('1.62.0');
    expect(pkg.scripts.start).toBe('next start');
  });

  test('Garmin 取数/健康源不引用 Playwright (原生 CDP/HTTP)', () => {
    const files = jsFiles('scripts/garmin');
    expect(files.length).toBeGreaterThan(0);
    for (const rel of files) {
      const src = read(rel);
      expect({ rel, playwright: /require\(['"](?:playwright|@playwright\/test|playwright-core)['"]\)|from ['"](?:playwright|@playwright\/test|playwright-core)['"]/.test(src) }).toEqual({ rel, playwright: false });
    }
  });

  test('安装浏览器是独立显式脚本, 常规测试/CI 命令不自动下载', () => {
    expect(pkg.scripts['e2e:install']).toBe('playwright install chromium');
    for (const name of ['test:e2e', 'test:unit', 'test:ci', 'build', 'start']) {
      expect(pkg.scripts[name]).not.toMatch(/playwright\s+install/);
    }
  });

  test('浏览器边界文档与脚本/运维/测试入口互相可达', () => {
    const doc = read('docs/browser-runtime.md');
    expect(doc).toContain('npm run e2e:install');
    expect(doc).toContain('127.0.0.1:9994');
    expect(doc).toContain('CI');
    for (const rel of ['README.md', 'docs/README.md', 'docs/ops.md', 'docs/data-sync.md', 'docs/testing-strategy.md', 'CONTRIBUTING.md', 'tests/README.md']) {
      expect({ rel, links: read(rel).includes('browser-runtime.md') }).toEqual({ rel, links: true });
    }
  });
});
