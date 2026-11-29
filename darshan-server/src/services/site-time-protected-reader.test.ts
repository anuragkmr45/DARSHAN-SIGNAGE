import { describe,expect,it } from 'vitest';
import { lstatSync } from 'node:fs';
import { readProtectedSiteTimeJson } from './site-time-health';
import { readProtectedSiteTimeJson as mediaRead } from '../../../darshan-media/src/site-time-health.js';
describe.runIf(process.env.SITE_TIME_PROTECTED_READER_TEST==='1')('actual protected reader rejects a root-owned leaf under mutable ancestors',()=>{
 it.each([['backend',readProtectedSiteTimeJson],['media',mediaRead]] as const)('%s refuses the actual root-owned regular file in a user-owned private temp directory',(_name,read)=>{const file='/tmp/darshan-site-time-qa-20261129/protected-reader-negative/root-leaf.json';expect(lstatSync(file).uid).toBe(0);expect(()=>read(file)).toThrow();});
});
