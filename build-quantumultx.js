// 薄封装：等价 node build-plugin.js --target quantumultx（参数透传）
import { execFileSync } from 'node:child_process';
try {
  execFileSync(process.execPath, ['build-plugin.js', '--target', 'quantumultx', ...process.argv.slice(2)], { stdio: 'inherit' });
} catch (error) {
  process.exit(error.status || 1);
}
