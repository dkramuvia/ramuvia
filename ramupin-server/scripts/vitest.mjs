/**
 * vitest 를 드라이브 문자를 대문자로 맞춘 폴더에서 실행합니다.
 *
 * Windows 에서 소문자 드라이브(e:\...)로 시작하면 vitest 가 자기 모듈을 두 경로(e:/, E:/)로 두 번 불러와
 * 모든 시험이 "Cannot read properties of undefined (reading 'config')" 로 시작도 못 합니다
 * (VS Code 등이 작업 폴더를 소문자로 넘기는 경우, 12-26). vitest 설정 파일은 이미 늦어서 여기서 맞춥니다.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const cwd = process.cwd().replace(/^[a-z]:/, (d) => d.toUpperCase());
const bin = join(cwd, 'node_modules', 'vitest', 'vitest.mjs');
const result = spawnSync(process.execPath, [bin, ...process.argv.slice(2)], { cwd, stdio: 'inherit' });
process.exit(result.status ?? 1);
